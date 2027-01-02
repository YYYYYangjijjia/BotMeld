import type { connected } from '../../server/test/connected.ts';

export const objective = String.raw`\[
\min_{\mathcal T}
\lambda_1 L_{\text{motion}}
+\lambda_2 L_{\text{smoothness}}
+\lambda_3 L_{\text{preservation}}
\]`;

export async function formulaReply(s: Awaited<ReturnType<typeof connected>>, sid: string) {
  const output = s.app.messages.output.bind(s.app.messages);
  const text = '目标函数如下。\n\n' + objective +
    '\n\n其中 $x_i$ 是位移，' + String.raw`\(\frac{a}{b}\)` +
    ' 是比值。\n\n$$E=mc^2, \\qquad a_1 + a_2 + a_3 + a_4 + a_5 + a_6 + a_7 + a_8 = 0$$\n\n`$a$`，$5 至 $10。' + String.raw`\(\badCommand{x}\)`;
  s.app.messages.output = (state, turn, e) => output(state, turn, e.type === 'message.completed' ? { ...e, text } : e);
  await s.chat(sid, '怎么同时考虑运动完整性和自然性？');
}
