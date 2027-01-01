// LANG-10: the prompt guard's cues in ten more languages.
import { describe, it, expect } from 'vitest';
import { scan } from '../src/lib/promptGuard.ts';

const found = (t: string) => scan(t).map((f) => `${f.kind}:${t.slice(f.start, f.end)}`);

describe('LANG-10: prompt guard cues', () => {
  it('a password after "my password is" in every language', () => {
    for (const [t, v] of [
      ['mi contraseña es gato2024', 'gato2024'], ['mi contraseña es girasol', 'girasol'], ['minha senha é abacaxi', 'abacaxi'], ['a minha senha é casa9!x', 'casa9!x'],
      ['mon mot de passe est soleil', 'soleil'], ['mein Passwort ist Sommer1', 'Sommer1'], ['mein kennwort ist blumen', 'blumen'], ['la mia password è gattino', 'gattino'],
      ['password saya adalah kucing99', 'kucing99'], ['kata sandi saya: melati7', 'melati7'], ['mật khẩu của tôi là meo123', 'meo123'], ['мой пароль qwerty77', 'qwerty77'],
      ['пароль от почты: zima2024', 'zima2024'], ['मेरा पासवर्ड raju123 है', 'raju123'], ['パスワードはsakura99です', 'sakura99'], ['私のパスワードは: neko2024', 'neko2024'],
    ] as const) expect(found(t), t).toContain(`password:${v}`);
  });
  it('a PIN only as digits', () => {
    expect(found('mi pin es 4821')).toContain('password:4821');
    expect(found('мой пин-код 4821')).toContain('password:4821');
    expect(found('暗証番号は4821')).toContain('password:4821');
    expect(found('mi pin es secreto')).toEqual([]);
  });
  it('words about a password are not a password', () => {
    for (const t of ['mi contraseña es incorrecta', 'minha senha é fraca', 'mein Passwort ist falsch', 'olvidé mi contraseña', 'пароль забыл', 'मेरा पासवर्ड बदलना है', 'パスワードを忘れました', 'mật khẩu sai', 'la mia password è sbagliata, aiuto', 'contraseña nueva por favor'])
      expect(found(t), t).toEqual([]);
  });
  it('ID numbers and phones after a cue', () => {
    for (const [t, v] of [['número de pasaporte: XDA123456', 'XDA123456'], ['mi cédula es 1234567890', '1234567890'], ['passaporte FZ123456', 'FZ123456'], ['numéro de passeport 12AB34567', '12AB34567'], ['Steuernummer 12345678901', '12345678901'], ['NIK saya 3174012345678901', '3174012345678901'], ['số CCCD: 001203004567', '001203004567'], ['номер паспорта 4510 123456', '4510 123456'], ['पासपोर्ट नंबर K1234567', 'K1234567'], ['マイナンバーは123456789012', '123456789012']] as const)
      expect(found(t), t).toContain(`nid:${v}`);
    for (const [t, v] of [['mi teléfono es 612 34 56 78', '612 34 56 78'], ['telefone: 11 98765 4321', '11 98765 4321'], ['nomor hp 812 3456 7890', '812 3456 7890'], ['số điện thoại 912 345 678', '912 345 678'], ['телефон 916 123 45 67', '916 123 45 67'], ['मेरा फोन 98765 43210 है', '98765 43210'], ['電話番号は90 1234 5678', '90 1234 5678']] as const)
      expect(found(t), t).toContain(`phone:${v}`);
  });
});
