import type {} from 'remark-parse';
import type { Construct, State } from 'micromark-util-types';
import type { Processor } from 'unified';

declare module 'micromark-util-types' {
  interface TokenTypeMap {
    bmFormula: 'bmFormula';
    bmFormulaBreak: 'bmFormulaBreak';
    bmFormulaEnd: 'bmFormulaEnd';
  }
}

// Claim complete TeX spans before Markdown consumes escapes, subscripts or
// matrix row separators. Code spans, code blocks and link URLs tokenize first.
const formula: Construct = {
  tokenize(effects, ok, nok) {
    const dollar = 36, slash = 92, bracket = 91;
    let open = 0, end = 0, display = false, escaped = false, count = 0;
    let last = 0, hasCommand = false;
    const first: State = code => {
      if (code === null) return nok(code);
      if (code === bracket && this.now().column !== 1) return nok(code);
      open = code;
      effects.enter('bmFormula');
      effects.consume(code);
      return delimiter;
    };
    const delimiter: State = code => {
      // Some stored replies already lost both escapes. Only recognize
      // standalone [ and ] lines enclosing an actual TeX command.
      if (open === bracket) {
        if (code === null || code >= -2) return nok(code);
        display = true;
        return body(code);
      }
      if (open === dollar) {
        if (code !== dollar) return body(code);
        display = true;
      } else {
        if (code !== 40 && code !== 91) return nok(code);
        display = code === 91;
        end = display ? 93 : 41;
      }
      effects.consume(code);
      return body;
    };
    const body: State = code => {
      if (code === null || count > 16384 || (!display && code < -2)) return nok(code);
      if (open === dollar && !escaped && code === dollar) {
        if (!count || (!display && last <= 32)) return nok(code);
        effects.enter('bmFormulaEnd');
        effects.consume(code);
        return display ? secondDollar : finish;
      }
      if (!count && !display && open === dollar && code <= 32) return nok(code);
      if (escaped && ((code >= 65 && code <= 90) || (code >= 97 && code <= 122))) hasCommand = true;
      if ((open === slash && escaped && code === end) ||
          (open === bracket && code === 93 && last < -2 && hasCommand)) {
        if (count < 2) return nok(code);
        effects.enter('bmFormulaEnd');
        effects.consume(code);
        return finish;
      }
      escaped = !escaped && code === slash;
      last = code;
      count++;
      // micromark needs a separate token for every physical line break.
      if (code < -2) effects.enter('bmFormulaBreak');
      effects.consume(code);
      if (code < -2) effects.exit('bmFormulaBreak');
      return body;
    };
    const secondDollar: State = code => {
      if (code !== dollar) return nok(code);
      effects.consume(code);
      return finish;
    };
    const finish: State = code => {
      if (open === bracket && code !== null && code >= -2) return nok(code);
      // "$5 and $10" is prose, even without spaces around a price.
      if (open === dollar && !display && code !== null && code >= 48 && code <= 57) return nok(code);
      // A display ending on its own line needs events beyond the outer exit.
      effects.exit('bmFormulaEnd');
      effects.exit('bmFormula');
      return ok(code);
    };
    return first;
  },
};

export function chatMath(this: Processor) {
  const data = this.data();
  (data.micromarkExtensions ??= []).push({ text: { 36: formula, 91: formula, 92: formula } });
  (data.fromMarkdownExtensions ??= []).push({
    enter: {
      bmFormula(token) {
        const value = this.sliceSerialize(token);
        this.enter({ type: 'inlineCode', value, data: { hName: 'span', hProperties: { 'data-formula': value } } }, token);
      },
    },
    exit: { bmFormula(token) { this.exit(token); } },
  });
}
