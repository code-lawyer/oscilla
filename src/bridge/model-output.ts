// Apply only to model replies. Source works and user-authored Markdown are data.
export function hasReasoningTag(text: string) {
  return /<\/?(?:think|analysis|reasoning)\b/i.test(text);
}
