import type {DateLayout} from '../dates.js';

/**
 * The date layouts one client file uses, declared once at module level. A method that wrote its layouts as object
 * literals would rebuild them on every call, and the same layout is usually shared by several methods.
 */
export interface LayoutPool {
  /** The expression that stands for `layout` in a method body: a module constant, or the literal for a bare date kind. */
  reference: (layout: DateLayout) => string;
  /** The module-level `const` declarations of every layout referenced so far, in order of first use. */
  declarations: () => string[];
}

export const createLayoutPool = (): LayoutPool => {
  const nameByLayout = new Map<string, string>();

  return {
    reference: (layout) => {
      const literal = JSON.stringify(layout);
      // 'date' and 'date-time' are strings: nothing is allocated for them, so there is nothing to hoist.
      if (typeof layout === 'string') return literal;

      let name = nameByLayout.get(literal);
      if (name === undefined) {
        name = `dateLayout${nameByLayout.size + 1}`;
        nameByLayout.set(literal, name);
      }
      return name;
    },
    // Map iteration is insertion order, so the constants come out in order of first use.
    declarations: () => [...nameByLayout].map(([literal, name]) => `const ${name}: DateLayout = ${literal};`),
  };
};
