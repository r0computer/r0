import { useEffect, useState } from 'preact/hooks';
import { onSpellcheckChange, spellcheckOn, textFieldProps } from '../lib/typing.ts';
/** Props for a field that holds chat text; follows the Settings choice live. */
export function useTextField(): Record<string, string | boolean> {
  const [on, setOn] = useState(spellcheckOn());
  useEffect(() => onSpellcheckChange(() => setOn(spellcheckOn())), []);
  return textFieldProps(on);
}
