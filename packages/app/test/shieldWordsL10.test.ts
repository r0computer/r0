// LANG-10: the shield's cues in ten more languages.
import { beforeAll, describe, it, expect } from 'vitest';
import { findPersonal, loadShieldWords } from '../src/lib/shield.ts';

beforeAll(async () => { await loadShieldWords(); });
const spans = (t: string) => findPersonal(t).map((f) => `${f.kind}:${f.text}`);

describe('LANG-10: shield cues', () => {
  it('dates of birth', () => {
    for (const [t, v] of [['fecha de nacimiento: 12 de marzo de 1990', '12 de marzo de 1990'], ['nasci em 03/04/1988', '03/04/1988'], ['je suis née le 5 juin 1979', '5 juin 1979'], ['geboren am 3. März 1985', '3. März 1985'], ['sono nato il 21/07/1992', '21/07/1992'], ['tanggal lahir 17 Agustus 1995', '17 Agustus 1995'], ['ngày sinh 12/05/1998', '12/05/1998'], ['дата рождения 12 марта 1990', '12 марта 1990'], ['जन्म तिथि 15/08/1991', '15/08/1991'], ['生年月日は1990年3月12日です', '1990年3月12日']] as const)
      expect(spans(t), t).toContain(`birthdate:${v}`);
  });
  it('user names', () => {
    for (const [t, v] of [['mi usuario es gatito_92', 'gatito_92'], ['nome de usuário: joao.silva', 'joao.silva'], ["nom d'utilisateur: mimi75", 'mimi75'], ['Benutzername: hans_k', 'hans_k'], ['nama pengguna: budi123', 'budi123'], ['логин: ivan_p', 'ivan_p'], ['ユーザー名はtaro_y', 'taro_y']] as const)
      expect(spans(t), t).toContain(`handle:${v}`);
  });
  it('names after "my name is" and family words, in small letters too', () => {
    for (const [t, v] of [['me llamo lucía fernández y vivo en sevilla', 'lucía fernández'], ['meu nome é joão', 'joão'], ['mon mari Laurent est malade', 'Laurent'], ['meine Tochter Lena ist krank', 'Lena'], ['mio fratello Giorgio non risponde', 'Giorgio'], ['nama saya Siti Rahma', 'Siti Rahma'], ['tên tôi là Trần Minh Tuấn', 'Trần Minh Tuấn'], ['меня зовут Иван Петров', 'Иван Петров'], ['мой брат Алексей живёт в Казани', 'Алексей'], ['मेरा नाम राहुल है', 'राहुल'], ['istri saya Dewi sakit', 'Dewi']] as const)
      expect(spans(t).some((x) => x.startsWith('name:') && x.includes(v)), `${t}: ${spans(t)}`).toBe(true);
  });
  it('addresses', () => {
    for (const [t, v] of [['rumah saya di Jalan Sudirman No. 5', 'Jalan Sudirman No. 5'], ['tôi ở số 12 đường Lê Lợi', 'số 12 đường Lê Lợi'], ['живу на улица Ленина, д. 5, кв. 12', 'улица Ленина, д. 5, кв. 12'], ['मकान नंबर 12', 'मकान नंबर 12'], ['住所は新宿区西新宿2丁目8番1号です', '新宿区西新宿2丁目8番1号']] as const)
      expect(spans(t), t).toContain(`address:${v}`);
  });
  it('ordinary messages keep their words', () => {
    for (const t of ['hola, ¿cómo estás?', 'obrigado pela ajuda', 'merci beaucoup', 'danke schön', 'terima kasih banyak', 'xin chào bạn', 'привет, как дела?', 'नमस्ते, आप कैसे हैं?', 'こんにちは、元気ですか'])
      expect(spans(t), t).toEqual([]);
  });
});
