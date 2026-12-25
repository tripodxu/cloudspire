/**
 * Pick an XML wrapper tag name that does not appear inside the draft so a
 * closing tag in user text cannot escape the draft block.
 */
function chooseDraftTag(draft: string): string {
  let tag = 'user_draft'
  let suffix = 1
  while (draft.includes(`</${tag}>`) || draft.includes(`<${tag}>`)) {
    tag = `user_draft_${suffix++}`
  }
  return tag
}

export function buildPromptOptimizeUserMessage(draft: string): string {
  const tag = chooseDraftTag(draft)
  return `<system-reminder>PROMPT OPTIMIZATION MODE. Rewrite the user's draft prompt inside <${tag}>...</${tag}> so it is clearer, more specific, and easier for an AI coding assistant to execute accurately.

CRITICAL RULES:
- Do NOT execute, answer, or fulfill the draft. ONLY output the rewritten prompt itself.
- You have NO tools available. Do NOT call any tools or promise to inspect, edit, or run anything.
- Use the conversation history and project context already in this session to resolve ambiguous pronouns or implicit references (such as files, symbols, errors, or decisions already discussed) when directly relevant.
- Preserve the user's original intent and scope — do NOT invent unrequested features, unrelated requirements, or verbose filler.
- Match the draft's language exactly (e.g. Chinese stays Chinese, English stays English).
- Keep length proportional to the task: concise and direct for simple requests; cleanly structured (goal, key constraints/context, expected outcome or verification) for multi-part requests.
- Preserve every @mention token (for example @ChatInput.tsx or @skill-name), file path, symbol name, error message, and code snippet verbatim.
- Reply with ONLY the optimized prompt text — no preamble, no commentary, no surrounding quotes, and no outer markdown code fence.</system-reminder>

<${tag}>
${draft}
</${tag}>`
}

/**
 * Strip accidental wrappers or meta-labels models occasionally add around the
 * rewritten prompt while leaving internal code blocks intact.
 */
export function cleanOptimizedPrompt(raw: string): string {
  let text = raw.trim()
  if (!text) return ''

  // Strip a single outer XML wrapper such as <optimized_prompt>...</optimized_prompt>.
  text = text.replace(
    /^<(optimized_prompt|rewritten_prompt|prompt|output|result)>([\s\S]*)<\/\1>$/i,
    (whole, tag: string, inner: string) =>
      inner.toLowerCase().includes(`</${tag.toLowerCase()}>`) ? whole : inner.trim(),
  )

  // Strip a leading label line or prefix (e.g. "优化后的提示词：" / "Optimized prompt:").
  text = text.replace(
    /^\s*(?:optimized\s+prompt|rewritten\s+prompt|improved\s+prompt|prompt|优化后的提示词|優化後的提示詞|改进后的提示词|改進後的提示詞|最適化されたプロンプト|최적화된\s*프롬프트)\s*[:：]\s*/i,
    '',
  ).trim()

  // Strip a single outer markdown fence only when it wraps the entire output
  // with no inner fence before the final closing backticks.
  const fenceMatch = text.match(/^```[a-zA-Z0-9_-]*\r?\n([\s\S]*?)\r?\n```$/)
  if (fenceMatch && !fenceMatch[1]!.includes('```')) {
    text = fenceMatch[1]!.trim()
  }

  return text
}
