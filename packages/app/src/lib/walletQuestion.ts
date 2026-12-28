/** The question put in the message box when a wallet report is attached. Its own module so the chat's first load
 *  does not pull in the wallet report code (NIGHT-1am: 7 KB of first-load code for one sentence). */
export const DEFAULT_QUESTION = 'Explain this wallet in plain words: balances, activity, approvals and risks. No buy or sell advice.';
