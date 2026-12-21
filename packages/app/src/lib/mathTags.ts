// The MathML elements r0 renders in formulas. The page watch accepts only these from MathML; anything else (for
// example annotation-xml, which can hold HTML) is reported as added by something outside r0.
export const MATHML_NS = 'http://www.w3.org/1998/Math/MathML';
export const MATH_TAGS = new Set(['math', 'mrow', 'mi', 'mn', 'mo', 'mtext', 'mspace', 'mfrac', 'msqrt', 'mroot', 'msub', 'msup', 'msubsup', 'munder', 'mover', 'munderover',
  'mtable', 'mtr', 'mtd', 'mpadded', 'mphantom', 'mstyle', 'menclose', 'mprescripts', 'mmultiscripts', 'ms']);
