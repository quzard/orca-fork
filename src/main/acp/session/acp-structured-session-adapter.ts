import { mailMatchesInputWaitPolicy } from '../../native-chat/agent-session-journal/journal-automatic-submission'
import { withInputOffer } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import { assertLiveInputTurn } from '../../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
import * as sharedPool from '../shared-server/acp-shared-server-pool'
import { startAcpStructuredSession } from './start/acp-structured-start'

import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type { AgentSessionExecutionLocation } from '#shared/agent-session/lifecycle/agent-session-record'
import { AgentSessionAcquisitionExitUnprovenError } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-acquisition-errors'

import type * as adapterTypes from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'

import { admitAcpDispatch, rejectedAcpDispatch } from '../turns/acp-dispatch-rejection'
import { compactAcpSession } from '../turns/acp-compact-dispatch'
import type { AcpStructuredSession } from './acp-structured-session-contract'

import * as msgOptions from '../turns/acp-message-execution-options'
import * as stop from '../turns/acp-structured-stop'
import { acpSteerCommand, refuseLiveModelCommand } from '../turns/acp-pending-steers'
import { acpSteerMode } from '../turns/acp-steer-mode'
import { acpDispatchPrompt } from '../turns/acp-prompt-content'
import type { AcpInputWaitPolicy } from '../turns/acp-turn-dispatch-contract'
import * as adapterDeps from './acp-structured-session-adapter-deps'
import { readAcpLiveOptions } from '../options/acp-live-options'
import * as perm from '../options/acp-deferred-permission-mode'
import { trackAcpBackgroundWrite } from '../options/acp-resume-cursor-sync'
import {
  acpControlsSettled,
  adoptSentAcpMode,
  applyAcpSessionOption
} from '../options/acp-session-option-write'
import { reportAcpModelOptionSwitch } from '../timeline/acp-session-event-routing'
import { acpOptionWriteBound, withAcpModelFallback } from '../turns/acp-model-command'
import * as childStop from '../turns/acp-structured-child-stop'
import * as relayWork from './acp-child-relay-open-work'
import * as childState from './children/acp-structured-child'
import { AcpStructuredChildren } from './children/acp-structured-child-lifecycle'
import { AcpConversationCopies } from '../conversation-copy/acp-conversation-copies'
import { AcpTextTasks } from '../text-task/acp-text-task'
import { supportsAcpStructuredLocation } from './acp-structured-location-support'
import { acpAcquireFailure } from './start/acp-startup-outcome'
import { openAcpStart } from './start/acp-structured-start-open'
import { AcpSessionDispatchGates } from './acp-dispatch-gates'

type SessionAdapter = adapterTypes.StructuredAgentSessionAdapter
type SetOptionInput = adapterTypes.StructuredAgentSessionSetOptionInput
type DispatchOutcome = adapterTypes.AgentSessionDispatchOutcome

function acpInputWaitPolicy(
  input: Pick<Parameters<SessionAdapter['dispatch']>[0], 'unwatched' | 'body'>
): AcpInputWaitPolicy {
  if (input.unwatched) {
    return true
  }
  const { body } = input
  if (
    body.origin === 'connector' ||
    body.asker !== undefined ||
    body.connectorConversation !== undefined ||
    body.connectorDelivery !== undefined ||
    body.connectorClaim !== undefined ||
    body.automationRun?.toConversation === true ||
    mailMatchesInputWaitPolicy('conversation', body.from)
  ) {
    return 'conversation'
  }
  return 'worker'
}

export class AcpStructuredSessionAdapter implements SessionAdapter {
  readonly atRestCommands: adapterDeps.AcpStructuredSessionAdapterDeps['atRestCommands']
  readonly reconcileAtRestHistory?: SessionAdapter['reconcileAtRestHistory']
  readonly forgetAtRestHistory?: SessionAdapter['forgetAtRestHistory']
  private readonly children: AcpStructuredChildren
  private readonly copies: AcpConversationCopies
  private readonly textTasks: AcpTextTasks
  private readonly sharedServers: ReturnType<typeof sharedPool.resolveAcpSharedServerPool>
  private readonly dispatchGates = new AcpSessionDispatchGates()
  private readonly cliFreshness: ReturnType<typeof relayWork.createAcpCliFreshnessHooks>
  readonly requiresCliUpgradeRestart!: NonNullable<SessionAdapter['requiresCliUpgradeRestart']>
  readonly isCliBinaryOutdatedForIdleSweep!: NonNullable<
    SessionAdapter['isCliBinaryOutdatedForIdleSweep']
  >
  constructor(private readonly deps: adapterDeps.AcpStructuredSessionAdapterDeps) {
    this.atRestCommands = deps.atRestCommands
    const { reconcileAtRestHistory, forgetAtRestHistory } = deps.spec
    this.children = new AcpStructuredChildren(deps)
    this.copies = new AcpConversationCopies(deps)
    this.textTasks = new AcpTextTasks(deps)
    this.sharedServers = sharedPool.resolveAcpSharedServerPool(deps)
    this.cliFreshness = relayWork.createAcpCliFreshnessHooks(
      deps.spec.agent,
      this.children.sessions,
      () => this.now()
    )
    const { requiresCliUpgradeRestart, isCliBinaryOutdatedForIdleSweep } = this.cliFreshness
    Object.assign(
      this,
      { requiresCliUpgradeRestart, isCliBinaryOutdatedForIdleSweep },
      reconcileAtRestHistory && { reconcileAtRestHistory, forgetAtRestHistory }
    )
  }

  generateText: NonNullable<SessionAdapter['generateText']> = (i) => this.textTasks.generate(i)
  copyConversation: NonNullable<SessionAdapter['copyConversation']> = (i) => this.copies.copy(i)
  supportsLocation = (loc: AgentSessionExecutionLocation): boolean =>
    supportsAcpStructuredLocation(this.deps.spec, loc, this.deps.isWindowsProcessStartTimeAvailable)

  async acquire(input: Parameters<SessionAdapter['acquire']>[0]) {
    const sessionId = input.identity.sessionId
    const gate = this.deps.spec.launchGate?.enter(input.signal)
    const attempt = this.children.starts.begin(gate?.signal ?? input.signal)
    try {
      if (!(await this.children.stop(sessionId))) {
        const agent = this.deps.spec.agent
        const error = new Error(`the previous ${agent} child for ${sessionId} could not be stopped`)
        throw new AgentSessionAcquisitionExitUnprovenError(error)
      }
      return await startAcpStructuredSession(
        this.deps,
        this.children,
        { ...input, signal: attempt.signal },
        attempt,
        this.now,
        this.graceMs,
        this.sharedServers,
        this.cliFreshness.tracker
      )
    } catch (error) {
      throw acpAcquireFailure(error)
    } finally {
      this.children.starts.end(attempt)
      gate?.leave()
    }
  }

  open: NonNullable<SessionAdapter['open']> = (i) => openAcpStart(this.children, i)
  startupEnding: NonNullable<SessionAdapter['startupEnding']> = (id, g) =>
    this.children.endings.get(id, g)
  retireStartup: NonNullable<SessionAdapter['retireStartup']> = (id, g) =>
    this.children.endings.retire(id, g)

  dispatch = withInputOffer(async (input) => {
    const lost = this.children.sessions.get(input.sessionId)
    if (lost && lost.journalClosed !== null) {
      // Protocol loss prevents dispatch even before exit is proven.
      return rejectedAcpDispatch(lost)
    }
    const session = this.live(input.sessionId)
    return this.dispatchGates.track(session, input, (mail) => this.dispatchTo(session, input, mail))
  })

  private async dispatchTo(
    session: AcpStructuredSession,
    input: Parameters<SessionAdapter['dispatch']>[0],
    mail: boolean
  ): Promise<DispatchOutcome> {
    const prompt = await acpDispatchPrompt(input.body, session, input.prependedContext)
    if (!Array.isArray(prompt)) {
      return { state: 'rejected', ...prompt }
    }
    const { sessionId, fence, signal, liveTurnId } = input
    const isCurrent = () =>
      this.children.sessions.get(sessionId) === session &&
      session.journalClosed === null &&
      (!session.closeRequested || session.turns.steerCancel.is('recycling'))
    if (!isCurrent()) {
      // Attachment reads may outlive the child; this send never reached it.
      return rejectedAcpDispatch(session)
    }
    signal?.throwIfAborted()
    input.onInputPreparation?.()
    return withAcpModelFallback(session, this.writeBound(session, signal), async (fallback) => {
      const steersMail = mail && session.turns.steersMail
      const command =
        liveTurnId !== undefined && fallback.command ? refuseLiveModelCommand : fallback.command
      const prepared = await msgOptions.prepareAcpMessageOptions(
        session,
        input.executionOptions,
        (key, value) => this.setOption({ sessionId, fence, key, value, signal }),
        () => isCurrent() && !session.closeRequested,
        signal,
        msgOptions.mailModelCommand(command, steersMail, session.turns),
        input.admitFreshInput
          ? this.children.staleModels.forSend(input, fallback, this.deps.freshlyListsModel)
          : undefined,
        input.body.origin === 'connector'
      )
      if (!prepared.applied) {
        return rejectedAcpDispatch(session)
      }
      if (!session.turns.steerCancel.is('recycling')) {
        await acpControlsSettled(session, signal)
        // A mode picked before this send (or deferred mid-turn) must reach the agent before the prompt does.
        await perm.flushDeferredAcpPermissionMode(session, this.writeBound(session, signal))
      }
      input.signal?.throwIfAborted()
      await input.beforeDispatch?.()
      input.signal?.throwIfAborted()
      const commit = fallback.admitting(() => {
        msgOptions.assertAcpConfirmedModel(session, prepared.confirmedModel)
        assertLiveInputTurn(liveTurnId, session.lane.openTurnId)
        const fresh = !session.turns.running
        const answering = session.options.answering
        if (
          fresh &&
          answering &&
          (answering.model !== session.options.settledSelection?.model ||
            (prepared.confirmedModel && answering.input !== prepared.confirmedModel))
        ) {
          reportAcpModelOptionSwitch(session, this.deps.onEvent)
        }
        session.turns.dispatch(
          {
            clientMessageId: input.clientMessageId,
            liveTurnId,
            automaticRelease: input.automaticRelease,
            inputWaitPolicy: acpInputWaitPolicy(input),
            from: input.body.from,
            prompt,
            requestedAt: input.requestedAt ?? this.now(),
            steerCommand: acpSteerCommand(session, input.body),
            ...msgOptions.acpTurnModelGuard(session, prepared.confirmedModel, input)
          },
          mail ? 'mail' : acpSteerMode(session, input.body)
        )
        if (fresh) {
          adoptSentAcpMode(session.options)
        }
        this.children.staleModels.admitted(sessionId, session.options)
      })
      return admitAcpDispatch(session, input.admitFreshInput, isCurrent, commit, signal)
    })
  }

  compact: NonNullable<SessionAdapter['compact']> = async (input) =>
    compactAcpSession(this.live(input.sessionId), input, this.setOption, this.children.sessions)

  cancelTurn: SessionAdapter['cancelTurn'] = (input) =>
    stop.cancelAcpStructuredTurn(this.live(input.sessionId), input)

  private readonly graceMs = (): number => this.deps.stopGraceMs ?? adapterDeps.ACP_STOP_GRACE_MS

  private readonly live = (sessionId: string): AcpStructuredSession => {
    const session = this.children.sessions.get(sessionId)
    if (!session || !childState.isAcpReadySession(session) || session.journalClosed !== null) {
      throw new Error(`no live ${this.deps.spec.agent} child owns ${sessionId}`)
    }
    return session
  }

  awaitStoppedRequestEnd = stop.requestEndWait((id) => this.session(id), this.graceMs)
  settlePermissionTransition = stop.acpPermissionTransition(
    this.live,
    this.graceMs,
    () => this.deps
  )
  launchAccountKey = (id: string) =>
    relayWork.acpChildLaunchAccountKey(this.session(id), this.deps.spec.launchAccount)
  launchAuthRetired = (id: string) => relayWork.acpChildAuthRetired(this.session(id))
  launchAuthSwitched = (id: string) => relayWork.acpChildAuthRetired(this.session(id))
  permissionModeRequiresAcquisition = (id: string, m: AgentChatPermissionChoice) => {
    const s = this.session(id)
    return childState.isAcpReadySession(s)
      ? perm.acpPermissionModeRequiresAcquisition(s, m)
      : undefined
  }
  runningPermissionMode = (id: string) => childState.acpRunningPermissionMode(this.session(id))
  permissionModeRefusedByPolicy = (id: string, m: AgentChatPermissionChoice) =>
    childState.isAcpPermissionModeRefusedByPolicy(this.session(id), m)
  permissionModePickRefused = this.permissionModeRefusedByPolicy

  applyPermissionMode: NonNullable<SessionAdapter['applyPermissionMode']> = async (i) => {
    const s = this.live(i.sessionId)
    if (s.fence === i.fence) {
      await perm.applyAcpPermissionModeWithDeferral(
        s,
        i.mode,
        this.writeBound(s),
        perm.acpDeferredPermissionHooks(s, this.deps)
      )
    }
  }

  answerPrompt: SessionAdapter['answerPrompt'] = (i) => this.live(i.sessionId).prompts.answer(i)

  setOption = (input: SetOptionInput) => {
    const s = this.live(input.sessionId)
    const onSwitch = () => reportAcpModelOptionSwitch(s, this.deps.onEvent)
    // Bound option writes so they cannot hold the session queue indefinitely.
    return applyAcpSessionOption(s, input, this.writeBound(s, input.signal), onSwitch).finally(() =>
      trackAcpBackgroundWrite(this.children.pendingBackgroundWrites, s.resumeCursorWrite)
    )
  }

  private writeBound = (session: AcpStructuredSession, signal?: AbortSignal) =>
    acpOptionWriteBound(this.deps, session, signal, (e) => this.children.connectionLost(session, e))

  canSetOptionWhileIdle = (i: SetOptionInput): boolean =>
    childState.canSetAcpOptionWhileIdle(this.session(i.sessionId), i)
  readOptions = async (i: { sessionId: string; fence: number }) =>
    readAcpLiveOptions(this.live(i.sessionId))
  // Not gated on ready: a list reported mid-startup is published only when it arrives.
  readCommands = (id: string) => this.session(id)?.options.readCommands()
  capturePendingOutput: SessionAdapter['capturePendingOutput'] = (input) =>
    this.children.capturePendingOutput?.(input)

  usageLimitWork = (id: string) => {
    const session = this.session(id)
    return session?.spec.agent === 'antigravity' && !session.ended
      ? session.lane?.translator.usageLimitWork(this.now())
      : undefined
  }

  usageLimitResetRead = (id: string, turnItemId: string) =>
    this.children.sessions.get(id)?.resetReads?.get(turnItemId)?.ready

  holdsDispatch = (id: string): boolean => {
    const s = this.session(id)
    return s ? childState.isAcpReadySession(s) && s.turns.running : false
  }
  steeringMode: SessionAdapter['steeringMode'] = (id) => {
    const s = this.session(id)
    // The host keeps later messages until a held steer settles, unless the agent takes them now.
    return childState.isAcpReadySession(s) &&
      (s.turns.takesPromptBetweenRounds ||
        (s.turns.running && s.turns.steersMail && s.turns.takesSteerNow)) &&
      !this.dispatchGates.preparing(s)
      ? 'inject'
      : 'queue'
  }

  takesMailNow = (id: string): boolean | 'worker' | 'conversation' => {
    const session = this.children.sessions.get(id)
    if (!childState.isAcpReadySession(session)) {
      return false
    }
    const policy = session.turns.takesMailNow
    return policy !== false && !this.dispatchGates.preparing(session) ? policy : false
  }

  takesSendNow = (id: string) => childState.takesSteer(this.children.sessions.get(id))

  queueBoundaryState = (id: string) =>
    this.dispatchGates.queueBoundaryState(this.children.sessions.get(id))

  private session = (id: string) => this.children.sessions.get(id)
  confirmIdle = (id: string) => relayWork.acpChildConfirmIdle(this.session(id), this.now())
  reconcileStaleChildWork = (id: string) =>
    relayWork.acpChildReconcileStaleWork(this.session(id), this.now())
  relayOpenWork = (id: string) => relayWork.acpChildRelayOpenWork(this.session(id), this.now())
  keptLaunchOutgrown = (id: string, o: boolean, w: () => Promise<boolean>) =>
    relayWork.acpChildKeptLaunchOutgrown(this.session(id), o, w, this.deps.backgroundCompaction)

  endedBeforeAcquire = (id: string, gen: string): boolean =>
    this.children.endedBeforeAcquire.get(id) === gen

  holdsLiveProviderProcess = (id: string, gen: string): boolean => {
    const s = this.session(id)
    return s?.acquisitionGeneration === gen && !s.connection.exited
  }

  acknowledgeSessionRelease = (id: string): void => {
    const s = this.session(id)
    if (s?.ended) {
      trackAcpBackgroundWrite(this.children.pendingBackgroundWrites, s.resumeCursorWrite)
      this.children.sessions.delete(id)
    }
  }

  // Until startup opens the session, the host retains responsibility for held sends.
  heldSends = (id: string): ReadonlySet<string> | undefined => this.session(id)?.turns?.heldSends
  stopBackgroundTasks: NonNullable<SessionAdapter['stopBackgroundTasks']> = (i) =>
    childStop.stopAcpChildren(this.live(i.sessionId), i.fence, i.taskIds, i.acknowledge)
  backgroundTaskStops = (id: string) => childStop.acpChildStopCapabilities(this.session(id))

  helperBackgroundCommand: SessionAdapter['helperBackgroundCommand'] = (sessionId) => {
    const session = this.children.sessions.get(sessionId)
    return session && !session.ended && session.spec.dialect.inTurnBackgroundExecute
      ? session.helperBackgroundCommand?.()
      : undefined
  }

  // A released or closed session's start has no reader left for its ending.
  closeSession: NonNullable<SessionAdapter['closeSession']> = (sessionId, observe, options) => {
    this.children.endings.retire(sessionId)
    const connection =
      this.children.sessions.get(sessionId)?.connection ??
      this.children.starts.failedConnection(sessionId)
    return this.children.close(sessionId).finally(() => {
      const result = options?.forMove && connection?.lastCloseResult
      if (result) {
        observe?.({ root: result.root, workload: result.tree ?? 'unverifiable' })
      }
    })
  }
  disposeSession = this.closeSession
  releaseAcquisition = (input: { sessionId: string }) => this.closeSession(input.sessionId)
  hasOwnedAcquisition = (id: string): boolean =>
    this.children.sessions.has(id) ||
    this.children.starts.failedSessionIds().includes(id) ||
    this.children.retiringCompactions.has(id)
  forceCloseSession = (id: string): Promise<boolean> => this.children.close(id, false)

  closeAll = (): Promise<void> => (
    this.cliFreshness.dispose(),
    sharedPool.closeAdapterWithSharedServers(
      this.children,
      [this.atRestCommands?.closeAll?.(), this.copies.closeAll(), this.textTasks.closeAll()],
      this.sharedServers
    )
  )

  drainPendingWrites = () => this.children.drainPendingWrites()

  private readonly now = (): number => (this.deps.now ?? Date.now)()
}
