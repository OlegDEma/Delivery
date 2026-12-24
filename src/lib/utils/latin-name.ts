/**
 * ТЗ docx 23.12.26 (п.5): Нова пошта приймає ПІБ Отримувача лише кирилицею, а Клієнти з Європи
 * часом пишуть латиницею («Testenko Test»). Тут — ПРОПОЗИЦІЯ запису українською; остаточний
 * запис завжди підтверджує Працівник, бо зворотна транслітерація неоднозначна.
 */
const PAIRS: [string, string][] = [
  ['shch', 'щ'], ['zgh', 'зг'], ['sch', 'щ'], ['zh', 'ж'], ['kh', 'х'], ['ts', 'ц'], ['ch', 'ч'], ['sh', 'ш'],
  ['ya', 'я'], ['ia', 'я'], ['ja', 'я'], ['yu', 'ю'], ['iu', 'ю'], ['ju', 'ю'], ['ye', 'є'], ['ie', 'є'], ['yi', 'ї'],
  ['a', 'а'], ['b', 'б'], ['c', 'к'], ['d', 'д'], ['e', 'е'], ['f', 'ф'], ['g', 'г'], ['h', 'г'], ['i', 'і'], ['j', 'й'],
  ['k', 'к'], ['l', 'л'], ['m', 'м'], ['n', 'н'], ['o', 'о'], ['p', 'п'], ['q', 'к'], ['r', 'р'], ['s', 'с'], ['t', 'т'],
  ['u', 'у'], ['v', 'в'], ['w', 'в'], ['x', 'кс'], ['y', 'и'], ['z', 'з'],
];

export const hasLatin = (s: string | null | undefined): boolean => /[a-z]/i.test(s ?? '');

export function suggestCyrillicName(name: string): string {
  return name.trim().replace(/[A-Za-z]+/g, (word) => {
    const w = word.toLowerCase().replace(/(sk|ck)(?:yy|yi|iy|ii|y|i)$/, 'ський').replace(/(sk|ck)a$/, 'ська').replace(/lh/g, 'льг');
    let out = '';
    for (let i = 0; i < w.length;) {
      const pair = PAIRS.find(([latin]) => w.startsWith(latin, i));
      out += pair ? pair[1] : w[i];
      i += pair ? pair[0].length : 1;
    }
    // «Andriy», «Yuriy» → «Андрій», «Юрій»; «Oleksiy» → «Олексій».
    out = out.replace(/іи$/, 'ій');
    return out.charAt(0).toUpperCase() + out.slice(1);
  });
}
