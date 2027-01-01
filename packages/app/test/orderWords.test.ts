import { describe, it, expect } from 'vitest';
import { parseOrder } from '../src/lib/tradeOrder.ts';
import { mayBeOrder } from '../src/lib/orderCheck.ts';
import { matchStocks } from '../src/lib/stockMatch.ts';
import { matchSvag } from '../src/lib/svag.ts';

const order = (t: string) => parseOrder(t, 'base');
const intent = (t: string) => { const o = order(t); if (o?.kind !== 'order') throw new Error(`${t}: ${JSON.stringify(o, (_, v) => typeof v === 'bigint' ? String(v) : v)}`); return o.intent; };

describe('LANG-10: typed orders in ten more languages', () => {
  it('reads 100 dollars of ETH in every language', () => {
    for (const t of [
      'compra 100 usd de eth', 'compra eth con 100 usdc', 'Compra 100 dólares de ETH por favor', 'quiero comprar eth con 100 usdc',
      'compre 100 dólares de eth', 'compre eth com 100 usdc', 'troque 100 usdc por eth', 'converta 100 usdc em eth',
      "achète 100 usd d'eth", 'achète eth avec 100 usdc', 'échange 100 usdc contre eth', 'convertis 100 usdc en eth',
      'kaufe eth für 100 usdc', 'kaufe eth mit 100 usdc', 'tausche 100 usdc gegen eth', 'ich will 100 usdc in eth tauschen', 'Kaufe 100 Dollar ETH bitte',
      'compra 100 usd di eth', 'compra eth con 100 usdc', 'scambia 100 usdc in eth', 'converti 100 usdc in eth',
      'beli eth dengan 100 usdc', 'beli eth senilai 100 usdc', 'tukar 100 usdc ke eth', 'saya mau beli 100 usd eth',
      'mua eth bằng 100 usdc', 'đổi 100 usdc sang eth', 'chuyển đổi 100 usdc sang eth', 'mua 100 usd eth',
      'купи eth на 100 usdc', 'купи eth за 100 usdc', 'обменяй 100 usdc на eth', 'купи eth на 100 долларов',
      '100 डॉलर का eth खरीदो', '100 usdc से eth खरीदो', '100 usdc को eth में बदलो', '100 dollar ka eth kharido', '100 usdc se eth kharido',
      'ETHを100ドル分買って', '100ドル分のETHを買って', '100USDCでETHを買ってください', '100USDCをETHに交換して', '１００ＵＳＤＣをＥＴＨに替えて',
    ]) {
      expect(mayBeOrder(t), t).toBe(true);
      expect(intent(t), t).toMatchObject({ pay: 'USDC', receive: 'ETH', amountIn: 100_000_000n });
    }
  });
  it('sells, swaps and takes parts of the balance', () => {
    for (const t of ['vende 0,1 eth por usdc', 'venda 0.1 eth por usdc', 'vends 0.1 eth contre usdc', 'verkaufe 0.1 eth gegen usdc', 'vendi 0.1 eth per usdc', 'jual 0.1 eth ke usdc', 'bán 0.1 eth lấy usdc', 'продай 0.1 eth за usdc', '0.1 eth को usdc में बेचो', '0.1ETHをUSDCに売って'])
      expect(intent(t), t).toMatchObject({ pay: 'ETH', receive: 'USDC', amountIn: 10n ** 17n });
    for (const t of ['vende la mitad de mis usdc por eth', 'venda a metade dos meus usdc por eth', 'vends la moitié de mes usdc contre eth', 'verkaufe die hälfte meiner usdc gegen eth', 'vendi la metà dei miei usdc per eth', 'jual setengah usdc saya ke eth', 'bán một nửa usdc của tôi lấy eth', 'продай половину моих usdc за eth', 'मेरा आधा usdc को eth में बेचो', 'USDCの半分をETHに売って']) {
      const i = intent(t);
      expect(i.pay, t).toBe('USDC');
      expect(i.receive, t).toBe('ETH');
      expect(i.part!.num / i.part!.den, t).toBe(0.5);
    }
  });
  it('asks only for what is missing, as in English', () => {
    expect(order('vende 0.1 eth')).toMatchObject({ kind: 'ask', missing: ['receive'], draft: { pay: 'ETH', amount: '0.1' } });
    expect(order('купи eth')).toMatchObject({ kind: 'ask', draft: { receive: 'ETH' } });
    expect(order('eth खरीदो')).toMatchObject({ kind: 'ask', draft: { receive: 'ETH' } });
    expect(order('ETHを買って')).toMatchObject({ kind: 'ask', draft: { receive: 'ETH' } });
    expect(order('compra 0.1 eth con usdc')).toMatchObject({ kind: 'order', intent: { pay: 'USDC', receive: 'ETH', out: 10n ** 17n } });
  });
  it('never reads a question or an ordinary message as an order', () => {
    for (const t of ['¿debería comprar eth?', 'debería comprar eth', 'cómo compro eth', 'devo comprar eth', 'comment acheter eth', 'soll ich eth kaufen', 'wie kaufe ich eth', 'come comprare eth', 'bagaimana beli eth', 'apakah saya harus beli eth', 'có nên mua eth không?', 'как купить eth', 'стоит ли купить eth', 'क्या मुझे eth खरीदना चाहिए', 'kya eth kharidna chahiye', 'ETHを買うべきですか', 'ETHを買うべき？', 'ETHはどう買う',
      'compra pan y leche', 'compré un coche ayer', 'vende tu casa', 'achète du pain', 'kaufe Brot und Milch', 'beli nasi goreng', 'mua sách cho con', 'купи хлеб', 'दूध खरीदो', 'パンを買って'])
      expect(order(t), t).toBeUndefined();
  });
  it('refuses a token that is not on the list, with the same sentence as in English', () => {
    expect(order('compra 100 usd de pepe')).toMatchObject({ kind: 'refuse', text: expect.stringMatching(/"pepe" is not on r0's list/) });
    expect(order('купи 100 usd pepe')).toMatchObject({ kind: 'refuse' });
  });
  it('keeps English and Turkish as they were', () => {
    expect(intent('change 100 usdc to eth')).toMatchObject({ pay: 'USDC', receive: 'ETH' });
    expect(order('change of plans')).toBeUndefined();
    expect(intent('100 dolarlik eth al')).toMatchObject({ pay: 'USDC', receive: 'ETH' });
  });
});

describe('LANG-10: share and earnings words', () => {
  const L = [{ s: 'NVDAc', c: '0xb20000000000000000000078ee7ce2fE4908108C', n: 'NVIDIA Corporation' }, { s: 'AMDc', c: '0xb200000000000000000000000000000000000a4d', n: 'Advanced Micro Devices, Inc.' }];
  it('a lower-case ticker next to a share word in the new languages is the share', () => {
    for (const t of ['amd saham', 'amd cổ phiếu', 'amd शेयर', 'saham amd', 'cổ phiếu amd', 'ações amd', 'акции amd']) expect(matchStocks(t, L).map((h) => h.symbol), t).toEqual(['AMDc']);
    expect(matchStocks('amd hari ini', L)).toEqual([]);
  });
  it('an earnings question about SVAG without a wallet, in the new languages', () => {
    for (const q of ['quanto ganhei com svag', 'combien ai-je gagné avec svag', 'wie viel habe ich mit svag verdient', 'quanto ho guadagnato con svag', 'berapa penghasilan saya dari svag', 'tôi kiếm được bao nhiêu từ svag', 'сколько я заработал на svag', 'मैंने svag से कितना कमाया', 'SVAGでいくら稼いだ'])
      expect(matchSvag(q, []), q).toEqual({ hits: [], needWallet: true });
    expect(matchSvag('svag', []).needWallet).toBe(false);
  });
});
