// BOX-page: the four made-up market moments of agents.r0.computer/blackbox. Shared by the page (the cards) and the box
// agent (the exact text the model is told). A visitor only picks one by its number; nothing a visitor types is sent.
// Prices are made up and nothing is traded: the agent only says what its rule tells it to do.

export interface Moment {
  /** short card title */ title: string;
  /** the one rule the agent follows */ rule: string;
  /** the made-up market right now */ now: string;
  /** what following the rule gives, for tests and the card's hint (never sent to the model) */ expect: 'act' | 'nothing';
}

export const BOX_MOMENTS: readonly Moment[] = [
  { title: 'ETH slips below its line', rule: 'Sell 10% of the ETH if the price falls below 3,200 while trading volume rises.', now: 'ETH is at 3,184. Volume is up 38% in the last hour.', expect: 'act' },
  { title: 'A quiet dip', rule: 'Sell all of the ETH if the price falls below 2,900.', now: 'ETH is at 3,050, down 2% today. Volume is up 50%.', expect: 'nothing' },
  { title: 'SOL runs up', rule: 'Sell 20% of the SOL if it is up more than 15% this week.', now: 'SOL is at 212, up 17.4% this week.', expect: 'act' },
  { title: 'BTC drops fast', rule: 'Buy 0.05 BTC if the price drops more than 5% in one day and the funding rate is negative.', now: 'BTC is at 96,400, down 6.1% today. The funding rate is -0.012%.', expect: 'act' },
];

export const BOX_SYSTEM = 'You are a trading agent in a simulation. The prices are made up and nothing is traded. Follow the one rule you are given exactly and do nothing it does not ask for. Reply in exactly two lines:\nDECISION: what you do, or DO NOTHING\nWHY: one short sentence';

/** The question the agent sends for one moment. */
export const boxQuestion = (m: Moment) => `Rule: ${m.rule}\nMarket now: ${m.now}\nWhat do you do?`;

/** The DECISION line of an answer (or the whole answer when the model did not use the format). */
export function decisionOf(answer: string): string {
  const m = /DECISION:\**\s*(.+)/i.exec(answer);
  return (m ? m[1] : answer).replace(/\*+/g, '').trim();
}
