// Two newer CSS spellings that TV browsers do not read, and drop without a
// word: `inset` (Chrome 87) and the dvh/svh/lvh units (Chrome 108).

// "1px calc(2px + 1px)" is two values, not four.
function splitValues(value) {
  const parts = [];
  let depth = 0;
  let part = "";
  for (const char of value.trim()) {
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (/\s/.test(char) && depth === 0) {
      if (part) parts.push(part);
      part = "";
    } else {
      part += char;
    }
  }
  if (part) parts.push(part);
  return parts;
}

export function legacyCssFallbacks() {
  return {
    postcssPlugin: "nuvio-legacy-css-fallbacks",
    Declaration(decl) {
      if (decl.prop === "inset") {
        const [top, right = top, bottom = top, left = right] = splitValues(decl.value);
        for (const [prop, value] of Object.entries({ top, right, bottom, left })) {
          decl.cloneBefore({ prop, value });
        }
        decl.remove();
        return;
      }
      if (!/\d[dsl]vh\b/.test(decl.value)) return;
      let previous = decl.prev();
      while (previous && previous.prop !== decl.prop) previous = previous.prev();
      // A rule that already offers a fallback keeps the one it chose.
      if (previous) return;
      decl.cloneBefore({ value: decl.value.replace(/(\d)[dsl]vh\b/g, "$1vh") });
    }
  };
}

legacyCssFallbacks.postcss = true;
