import { syntaxColors, readableInk, type Colors } from '../../server/src/visual-format.ts';

// Emit the complete set even for a built-in palette, so switching themes
// clears every previous override. Only validated swatches enter the gradient.
export function themeTokens(c?: Colors) {
  const ink = c && readableInk(c.accent);
  const tokens: Record<string, string | undefined> = {
    accent: c?.accent,
    'accent-soft': c?.soft,
    'accent-ink': ink,
    'accent-ring': c && c.accent + '40',
    'text-button': c?.accent,
    'small-accent': c?.accent,
    'phone-action': c?.accent,
    'phone-action-ink': ink,
    paper: c?.paper,
    ground: c?.ground,
    sidebar: c?.sidebar ?? c?.ground,
    card: c?.panel,
    'card-soft': c?.soft,
    'custom-chat': c?.chat,
    'bot-bubble': c?.bot,
    'user-bg': c?.user,
    'user-bubble': c?.user,
    'user-ink': c?.userText ?? c?.text,
    ink: c?.text,
    ink2: c?.secondary,
    quiet: c?.secondary,
    'custom-link': c?.link,
    line: c?.border,
    'line-strong': c?.border,
    'custom-focus': c?.focus,
    selection: c?.selection,
    'selection-ink': c?.selectionText ?? (c?.selection && readableInk(c.selection)),
    hover: c?.hover,
    'custom-markdown': c?.markdown,
    'custom-quote': c?.quote,
    'custom-code': c?.code,
    'custom-glow': c?.glow,
    addition: c?.addition,
    deletion: c?.deletion,
    'custom-gradient':
      c?.gradientStart || c?.gradientEnd
        ? 'linear-gradient(' + (c.gradientStart ?? c.paper) + ',' + (c.gradientEnd ?? c.ground) + ')'
        : undefined,
  };
  for (const key of syntaxColors) tokens['syntax-' + key] = c?.syntax?.[key];
  return tokens;
}
