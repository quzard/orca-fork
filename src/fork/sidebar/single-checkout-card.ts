// 主机目录卡片去掉只重复卡片名字的部分（F054）：目录前缀、主要徽标、分支行和文件夹路径行。
import { getRuntimePathBasename } from '../../shared/file-access/cross-platform-path'
import type {
  CardIdentityFacts,
  WorktreeCardIdentityInput,
  WorktreeCardIdentityOverrides
} from '../../shared/fork-hooks/sidebar-card-identity'
import type {
  CardTemplate,
  CardTemplateNode
} from '../../shared/workspace-cards/card-template-schema'

const DEFAULT_BRANCHES = new Set(['main', 'master'])
const UNCHANGED: WorktreeCardIdentityOverrides = Object.freeze({})
// 空分支藏起经典和紧凑样式的分支行；identity 为 null 藏起新样式的同一行。
const NO_BRANCH_ROW: CardIdentityFacts = Object.freeze({ branch: '', identity: null })

export function singleCheckoutCardIdentity(
  input: WorktreeCardIdentityInput
): WorktreeCardIdentityOverrides {
  const label = input.directoryLabel
  // 只有主机目录行带 directoryLabel；空串是不画前缀的同项目子工作区。
  if (label === undefined) {
    return UNCHANGED
  }
  const title = input.visibleCardTitle.trim()
  if (!title) {
    return UNCHANGED
  }
  if (input.isFolder) {
    return folderCardIdentity(input, label, title)
  }
  if (input.worktree.isMainWorktree && label && hasAutomaticTitle(input, title)) {
    return mainCheckoutIdentity(input.branch, label)
  }
  if (input.branch && title === input.branch) {
    return { forkCardIdentity: { facts: NO_BRANCH_ROW } }
  }
  return UNCHANGED
}

// 名字没有固定（跟随分支），新样式也没有换成议题或 PR 的标题。
function hasAutomaticTitle(input: WorktreeCardIdentityInput, title: string): boolean {
  if (title !== input.worktree.displayName.trim()) {
    return false
  }
  const mode = input.worktree.displayNameMode
  // 配对服务器的行不带 displayNameMode；名字等于分支时就是自动名。
  return mode === undefined ? input.branch !== '' && title === input.branch : mode === 'automatic'
}

// 主检出的标题换成目录名，正常字号占满一行；不是 main/master 的分支淡色跟在后面。
function mainCheckoutIdentity(branch: string, label: string): WorktreeCardIdentityOverrides {
  const trailing = branch && !DEFAULT_BRANCHES.has(branch) && branch !== label ? branch : ''
  return {
    visibleCardTitle: label,
    directoryLabel: '',
    forkCardIdentity: {
      facts: { ...NO_BRANCH_ROW, isMain: false },
      ...(trailing ? { trailingBranch: trailing } : {})
    }
  }
}

// 名字等于目录名的文件夹项目只画一次名字。第二行只剩同名的文件夹路径时也去掉：
// 模板只给 kind 为 folder 的卡片画路径行，所以改报 git；git 卡片才画的主要徽标同时关掉。
// 行上有仓库徽标（hideRepoBadge 为 false）时第二行不只是重复，保留。
function folderCardIdentity(
  input: WorktreeCardIdentityInput,
  label: string,
  title: string
): WorktreeCardIdentityOverrides {
  if (title !== label) {
    return UNCHANGED
  }
  if (!input.hideRepoBadge || getRuntimePathBasename(input.worktree.path) !== title) {
    return { directoryLabel: '' }
  }
  return {
    directoryLabel: '',
    forkCardIdentity: { facts: { kind: 'git', isMain: false, identity: null } }
  }
}

const transformedTemplates = new WeakMap<CardTemplate, CardTemplate>()

function patchTitleIndicatorsNode(node: CardTemplateNode): CardTemplateNode {
  if (node.el === 'Indicators' && !node.props?.hover) {
    return {
      ...node,
      props: { ...node.props, hover: "=vars.classic ? 'meta' : ''" }
    }
  }
  if (!node.children) {
    return node
  }
  const nextChildren = node.children.map(patchTitleIndicatorsNode)
  return nextChildren.every((child, idx) => child === node.children?.[idx])
    ? node
    : { ...node, children: nextChildren }
}

/**
 * 经典样式下若第二行（meta-row）左侧没有任何徽标、分支或路径内容，
 * 不应仅因为右侧有端口/PR 等指示器而撑出一整行空白：
 * 将指示器上移到标题行右侧（titleIndicators），并收起 meta-row。
 * 上游 #42867 已对新样式这样做（vars.metaLead），这里只把同一条件扩到经典样式（上游 #55321 起 v2 卡片另有 line2Present，不动）。
 */
export function singleCheckoutCardTemplate(template: CardTemplate): CardTemplate {
  const cached = transformedTemplates.get(template)
  if (cached) {
    return cached
  }
  if (
    template.vars?.metaIndicators !==
      'vars.metaRow && vars.indicators && (vars.v2 ? vars.line2Present : vars.classic || vars.metaLead)' ||
    template.vars?.titleIndicators !== 'vars.indicators && !vars.metaIndicators'
  ) {
    return template
  }
  const identityBlock = template.defs?.IdentityBlock
  const nextTemplate: CardTemplate = {
    ...template,
    vars: {
      ...template.vars,
      // 上游 v2 卡片自己决定第二行（line2Present），只改经典分支。
      metaIndicators:
        'vars.metaRow && vars.indicators && (vars.v2 ? vars.line2Present : vars.metaLead)'
    },
    ...(identityBlock
      ? {
          defs: {
            ...template.defs,
            IdentityBlock: patchTitleIndicatorsNode(identityBlock)
          }
        }
      : {})
  }
  transformedTemplates.set(template, nextTemplate)
  return nextTemplate
}
