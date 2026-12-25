// S1d: Shielded route. A second tier, apart from Verified: models at providers that read the text (no enclave), reached
// through one aggregator and only on endpoints it lists as strict zero data retention (safety_retention false).
//
// What r0 still controls: the device swaps personal data for placeholders before sending (app lib/shield.ts); requests
// arrive only through the OHTTP relay (no address), paid with blind credits (no account), answers are padded by the
// relay layer, and nothing here sends an identifier upstream (no `user` field, no referer, no title). The gateway sees
// the placeholder text while it passes, like the provider; it logs sizes and times only.
//
// Off unless BOTH: a key in .secrets/shielded.env (OPENROUTER_API_KEY) and R0_SHIELDED=1 (set only after the owner
// confirms Shielded mode in TASK.md). Hard upstream spend cap per UTC day (default 5 USD): an estimate is reserved
// before sending, the provider's actual cost is booked after.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { json, type Req, type Res } from './types.ts';
import { creditsFor } from '../../attest/src/client.ts';
import type { CreditIssuer } from './credits.ts';
import type { ModelInfo } from './upstream/types.ts';
import { log } from './log.ts';
import type { Tickets } from './shieldedTickets.ts';
import type { ShieldedTrial } from './shieldedTrial.ts';
import { TRIAL_MAX_OUTPUT, TRIAL_MAX_BODY } from '../../attest/src/shieldedTrial.ts';

export const ZDR_LIST = 'https://openrouter.ai/api/v1/endpoints/zdr';
export const CHAT_URL = 'https://openrouter.ai/api/v1/chat/completions';
/** S1-terms: OpenRouter's written permission asks for these on every request. The same fixed values for everyone:
 *  never anything about the user, the chat or the page. */
export const ATTRIBUTION = Object.freeze({ 'HTTP-Referer': 'https://app.r0.computer', 'X-Title': 'r0' });

/** The starting list (research/s1-shielded.md). Only models r0 cannot serve Verified; never abliterated ones. */
/** `rec`: one of the 8 shown before "Show all" in the app's picker; `code`: made for coding; `old`: an older generation
 *  or dated version, under "Older models" (closed by default) in the picker (S1-all). */
export const SHIELDED_START: { id: string; name: string; family: string; only?: string; rec?: true; code?: true; old?: true }[] = [
  { id: 'anthropic/claude-opus-5.5', name: 'Claude Opus 5.5', family: 'Anthropic', rec: true },
  { id: 'anthropic/claude-sonnet-5.6', name: 'Claude Sonnet 5.6', family: 'Anthropic', rec: true },
  { id: 'anthropic/claude-haiku-5.5', name: 'Claude Haiku 5.5', family: 'Anthropic', rec: true },
  { id: 'openai/gpt-6-astra', name: 'GPT-6 Astra', family: 'OpenAI', only: 'Azure' },
  { id: 'openai/gpt-6.1-sol', name: 'GPT-6.1 Sol', family: 'OpenAI', only: 'Azure', rec: true },
  { id: 'openai/gpt-6.1-terra', name: 'GPT-6.1 Terra', family: 'OpenAI', only: 'Azure' },
  { id: 'openai/gpt-6-luna', name: 'GPT-6 Luna', family: 'OpenAI', only: 'Azure', rec: true },
  { id: 'x-ai/grok-4.7', name: 'Grok 4.7', family: 'xAI', rec: true },
  { id: 'x-ai/grok-4.6', name: 'Grok 4.6', family: 'xAI' },
  { id: 'mistralai/mistral-large-4-0', name: 'Mistral Large 4', family: 'Mistral', rec: true },
  { id: 'mistralai/mistral-5-flash', name: 'Mistral 5 Flash', family: 'Mistral' },
  { id: 'meta/muse-spark-open', name: 'Muse Spark Open', family: 'Meta' },
  { id: 'meta-llama/llama-4-maverick', name: 'Llama 4 Maverick', family: 'Meta' },
  { id: 'qwen/qwen3.8-2.4t-a95b', name: 'Qwen3.8 2.4T', family: 'Qwen' },
  { id: 'deepseek/deepseek-v4-pro', name: 'DeepSeek V4 Pro', family: 'DeepSeek', rec: true },
  { id: 'z-ai/glm-5.4', name: 'GLM 5.4', family: 'Z.ai' },
  { id: 'minimax/minimax-m4', name: 'MiniMax M4', family: 'MiniMax' },
  { id: 'xiaomi/mimo-v2.6-pro', name: 'MiMo V2.6 Pro', family: 'Xiaomi' },
  { id: 'tencent/hy4', name: 'Hy4', family: 'Tencent' },
  { id: 'cohere/command-a-plus', name: 'Command A+', family: 'Cohere' },
  { id: 'nvidia/nemotron-3-ultra-550b-a55b', name: 'Nemotron 3 Ultra', family: 'NVIDIA' },
  { id: 'reflection/beam-1.0-501b-a23b', name: 'Beam 1.0', family: 'Reflection' },
  { id: 'prime-intellect/intellect-4', name: 'INTELLECT-4', family: 'Prime Intellect' },
  { id: 'amazon/ergo-1.0', name: 'Ergo 1.0', family: 'Amazon' },
  // S1-more (2026-12-22): every maintained text model with a strict-ZDR endpoint, current and previous generation
  // (research/s1-shielded.md has what was checked and left out). One live request each passed.
  { id: 'anthropic/claude-opus-4.8', name: 'Claude Opus 4.8', family: 'Anthropic' },
  { id: 'anthropic/claude-sonnet-4.6', name: 'Claude Sonnet 4.6', family: 'Anthropic' },
  { id: 'anthropic/claude-haiku-4.5', name: 'Claude Haiku 4.5', family: 'Anthropic' },
  { id: 'openai/gpt-6-astra-pro', name: 'GPT-6 Astra Pro', family: 'OpenAI', only: 'Azure' },
  { id: 'openai/gpt-6.1-sol-pro', name: 'GPT-6.1 Sol Pro', family: 'OpenAI', only: 'Azure' },
  { id: 'openai/gpt-6.1-terra-pro', name: 'GPT-6.1 Terra Pro', family: 'OpenAI', only: 'Azure' },
  { id: 'openai/gpt-6-luna-pro', name: 'GPT-6 Luna Pro', family: 'OpenAI', only: 'Azure' },
  { id: 'openai/gpt-5.6-sol', name: 'GPT-5.6 Sol', family: 'OpenAI', only: 'Azure' },
  { id: 'openai/gpt-5.6-terra', name: 'GPT-5.6 Terra', family: 'OpenAI', only: 'Azure' },
  { id: 'openai/gpt-5.6-luna', name: 'GPT-5.6 Luna', family: 'OpenAI', only: 'Azure' },
  { id: 'openai/gpt-5.3-codex', name: 'GPT-5.3 Codex', family: 'OpenAI', only: 'Azure', code: true },
  { id: 'openai/gpt-oss-20b', name: 'gpt-oss 20B', family: 'OpenAI' },
  { id: 'mistralai/mistral-medium-3-5', name: 'Mistral Medium 3.5', family: 'Mistral' },
  { id: 'mistralai/mistral-small-2603', name: 'Mistral Small (2603)', family: 'Mistral' },
  { id: 'mistralai/codestral-2508', name: 'Codestral (2508)', family: 'Mistral', code: true },
  { id: 'mistralai/ministral-14b-2512', name: 'Ministral 14B', family: 'Mistral' },
  { id: 'mistralai/mistral-5-nano', name: 'Mistral 5 Nano', family: 'Mistral' },
  { id: 'mistralai/mistral-large-2512', name: 'Mistral Large 3 (2512)', family: 'Mistral' },
  { id: 'meta/muse-glimmer-1.5', name: 'Muse Glimmer 1.5', family: 'Meta' },
  { id: 'meta-llama/llama-4-scout', name: 'Llama 4 Scout', family: 'Meta' },
  { id: 'qwen/qwen3.5-397b-a17b', name: 'Qwen3.5 397B', family: 'Qwen' },
  { id: 'qwen/qwen3-coder-next', name: 'Qwen3 Coder Next', family: 'Qwen', code: true },
  { id: 'qwen/qwen3.5-9b', name: 'Qwen3.5 9B', family: 'Qwen' },
  { id: 'deepseek/deepseek-v4-pro-0813', name: 'DeepSeek V4 Pro (0813)', family: 'DeepSeek' },
  { id: 'deepseek/deepseek-v3.2', name: 'DeepSeek V3.2', family: 'DeepSeek' },
  { id: 'z-ai/glm-4.7', name: 'GLM 4.7', family: 'Z.ai' },
  { id: 'minimax/minimax-m3.1-flash', name: 'MiniMax M3.1 Flash', family: 'MiniMax' },
  { id: 'xiaomi/mimo-v2.6-flash', name: 'MiMo V2.6 Flash', family: 'Xiaomi' },
  { id: 'tencent/hy4-flash', name: 'Hy4 Flash', family: 'Tencent' },
  { id: 'cohere/command-a', name: 'Command A', family: 'Cohere' },
  { id: 'nvidia/nemotron-3.5-super-vl', name: 'Nemotron 3.5 Super VL', family: 'NVIDIA' },
  { id: 'nvidia/nemotron-3.5-lightning', name: 'Nemotron 3.5 Lightning', family: 'NVIDIA' },
  { id: 'amazon/nova-2-lite-v1', name: 'Nova 2 Lite', family: 'Amazon' },
  { id: 'moonshotai/kimi-k2.7-code', name: 'Kimi K2.7 Code', family: 'Moonshot AI', code: true },
  { id: 'moonshotai/kimi-k2.6', name: 'Kimi K2.6', family: 'Moonshot AI' },
  { id: 'thinkingmachines/inkling-2-mini', name: 'Inkling 2 Mini', family: 'Thinking Machines' },
  { id: 'inclusionai/ling-3.2-flash', name: 'Ling 3.2 Flash', family: 'inclusionAI' },
  { id: 'inclusionai/ling-3.2-air', name: 'Ling 3.2 Air', family: 'inclusionAI' },
  { id: 'kt/midm-k-3.0-pro', name: 'Mi:dm K 3.0 Pro', family: 'KT' },
  { id: 'motif-technologies/motif-3', name: 'Motif 3', family: 'Motif Technologies' },
  { id: 'upstage/solar-pro4', name: 'Solar Pro 4', family: 'Upstage' },
  { id: 'upstage/solar-mini-4-5', name: 'Solar Mini 4.5', family: 'Upstage' },
  { id: 'writer/palmyra-x5', name: 'Palmyra X5', family: 'Writer' },
  { id: 'rekaai/reka-edge', name: 'Reka Edge', family: 'Reka' },
  { id: 'fireworks/ember-1', name: 'Ember 1', family: 'Fireworks' },
  { id: 'particle-ai/particle-1', name: 'Particle 1', family: 'Particle AI' },
  { id: 'microsoft/phi-4', name: 'Phi-4', family: 'Microsoft' },
  { id: 'ibm-granite/granite-4.2-8b', name: 'Granite 4.2 8B', family: 'IBM' },
  { id: 'liquid/lfm-2.5-24b-a2b', name: 'LFM 2.5 24B', family: 'Liquid AI' },
  { id: 'google/gemma-4-26b-a4b-it', name: 'Gemma 4 26B', family: 'Google' },
  // owner note on S1-more: small, mini, nano and micro models too
  { id: 'mistralai/ministral-8b-2512', name: 'Ministral 8B', family: 'Mistral' },
  { id: 'mistralai/ministral-3b-2512', name: 'Ministral 3B', family: 'Mistral' },
  { id: 'mistralai/mistral-small-3.2-24b-instruct', name: 'Mistral Small 3.2 24B', family: 'Mistral' },
  { id: 'openai/gpt-5.4-mini', name: 'GPT-5.4 Mini', family: 'OpenAI', only: 'Azure' },
  { id: 'openai/gpt-5.4-nano', name: 'GPT-5.4 Nano', family: 'OpenAI', only: 'Azure' },
  { id: 'google/gemma-3-12b-it', name: 'Gemma 3 12B', family: 'Google' },
  { id: 'google/gemma-3-4b-it', name: 'Gemma 3 4B', family: 'Google' },
  { id: 'qwen/qwen3.5-35b-a3b', name: 'Qwen3.5 35B', family: 'Qwen' },
  { id: 'liquid/lfm-3-1.7b', name: 'LFM 3 1.7B', family: 'Liquid AI' },
  { id: 'amazon/nova-micro-v1', name: 'Nova Micro', family: 'Amazon' },
  { id: 'amazon/nova-lite-v1', name: 'Nova Lite', family: 'Amazon' },
  // S1-all (owner decision, 2026-12-22): every other strict-ZDR model that is still served, answered one live test and is
  // really different; research/s1-shielded.md has the table with the ones left out and why.
  { id: 'amazon/nova-pro-v1', name: 'Nova Pro', family: 'Amazon', old: true },
  { id: 'anthropic/claude-opus-5', name: 'Claude Opus 5', family: 'Anthropic', old: true },
  { id: 'anthropic/claude-sonnet-5.5', name: 'Claude Sonnet 5.5', family: 'Anthropic', old: true },
  { id: 'anthropic/claude-sonnet-5', name: 'Claude Sonnet 5', family: 'Anthropic', old: true },
  { id: 'anthropic/claude-opus-4.7', name: 'Claude Opus 4.7', family: 'Anthropic', old: true },
  { id: 'anthropic/claude-opus-4.6', name: 'Claude Opus 4.6', family: 'Anthropic', old: true },
  { id: 'anthropic/claude-opus-4.5', name: 'Claude Opus 4.5', family: 'Anthropic', old: true },
  { id: 'anthropic/claude-opus-4.1', name: 'Claude Opus 4.1', family: 'Anthropic', old: true },
  { id: 'anthropic/claude-sonnet-4.5', name: 'Claude Sonnet 4.5', family: 'Anthropic', old: true },
  { id: 'cohere/command-r-plus-08-2024', name: 'Command R+ (08-2024)', family: 'Cohere', old: true },
  { id: 'cohere/command-r7b-12-2024', name: 'Command R7B (12-2024)', family: 'Cohere', old: true },
  { id: 'deepseek/deepseek-v4-flash-0731', name: 'DeepSeek V4 Flash (0731)', family: 'DeepSeek', old: true },
  { id: 'deepseek/deepseek-v4-flash', name: 'DeepSeek V4 Flash (0423)', family: 'DeepSeek', old: true },
  { id: 'deepseek/deepseek-chat-v3.1', name: 'DeepSeek V3.1', family: 'DeepSeek', old: true },
  { id: 'deepseek/deepseek-chat-v3-0324', name: 'DeepSeek V3 (0324)', family: 'DeepSeek', old: true },
  { id: 'deepseek/deepseek-chat', name: 'DeepSeek V3', family: 'DeepSeek', old: true },
  { id: 'deepseek/deepseek-r1-0528', name: 'DeepSeek R1 (0528)', family: 'DeepSeek', old: true },
  { id: 'tngtech/deepseek-r1t2-chimera', name: 'R1T2 Chimera', family: 'TNG', old: true },
  { id: 'google/gemma-3-27b-it', name: 'Gemma 3 27B', family: 'Google' },
  { id: 'google/gemma-2-27b-it', name: 'Gemma 2 27B', family: 'Google', old: true },
  { id: 'inclusionai/lingsante-3.1-air-vl', name: 'LingSante 3.1 Air (medical)', family: 'inclusionAI' },
  { id: 'meta-llama/llama-3.1-70b-instruct', name: 'Llama 3.1 70B', family: 'Meta', old: true },
  { id: 'meta-llama/llama-3.1-8b-instruct', name: 'Llama 3.1 8B', family: 'Meta', old: true },
  { id: 'meta-llama/llama-3.2-3b-instruct', name: 'Llama 3.2 3B', family: 'Meta', old: true },
  { id: 'meta/muse-glimmer-30b', name: 'Muse Glimmer 30B', family: 'Meta' },
  { id: 'minimax/minimax-m3', name: 'MiniMax M3', family: 'MiniMax' },
  { id: 'minimax/minimax-m2.7', name: 'MiniMax M2.7', family: 'MiniMax', old: true },
  { id: 'minimax/minimax-m2.5', name: 'MiniMax M2.5', family: 'MiniMax', old: true },
  { id: 'mistralai/mistral-small-3.1-24b-instruct', name: 'Mistral Small 3.1 24B', family: 'Mistral', old: true },
  { id: 'mistralai/mistral-small-24b-instruct-2501', name: 'Mistral Small 3 24B', family: 'Mistral', old: true },
  { id: 'mistralai/mistral-nemo', name: 'Mistral Nemo', family: 'Mistral', old: true },
  { id: 'mistralai/pixtral-large-2502', name: 'Pixtral Large (2502)', family: 'Mistral', old: true },
  { id: 'moonshotai/kimi-k2.5', name: 'Kimi K2.5', family: 'Moonshot AI', old: true },
  { id: 'nvidia/nemotron-3-super-120b-a12b', name: 'Nemotron 3 Super', family: 'NVIDIA', old: true },
  { id: 'openai/gpt-6-sol-pro', name: 'GPT-6 Sol Pro', family: 'OpenAI', only: 'Azure', old: true },
  { id: 'openai/gpt-6-sol', name: 'GPT-6 Sol', family: 'OpenAI', only: 'Azure', old: true },
  { id: 'openai/gpt-5.6-sol-pro', name: 'GPT-5.6 Sol Pro', family: 'OpenAI', only: 'Azure', old: true },
  { id: 'openai/gpt-5.6-terra-pro', name: 'GPT-5.6 Terra Pro', family: 'OpenAI', only: 'Azure', old: true },
  { id: 'openai/gpt-5.6-luna-pro', name: 'GPT-5.6 Luna Pro', family: 'OpenAI', only: 'Azure', old: true },
  { id: 'openai/gpt-5.5', name: 'GPT-5.5', family: 'OpenAI', only: 'Azure', old: true },
  { id: 'openai/gpt-5.4-pro', name: 'GPT-5.4 Pro', family: 'OpenAI', only: 'Azure', old: true },
  { id: 'openai/gpt-5.4', name: 'GPT-5.4', family: 'OpenAI', only: 'Azure', old: true },
  { id: 'openai/gpt-5.2', name: 'GPT-5.2', family: 'OpenAI', only: 'Azure', old: true },
  { id: 'openai/gpt-5.2-codex', name: 'GPT-5.2 Codex', family: 'OpenAI', only: 'Azure', code: true, old: true },
  { id: 'openai/gpt-5.1', name: 'GPT-5.1', family: 'OpenAI', only: 'Azure', old: true },
  { id: 'openai/gpt-5.1-codex-max', name: 'GPT-5.1 Codex Max', family: 'OpenAI', only: 'Azure', code: true, old: true },
  { id: 'openai/gpt-5.1-codex', name: 'GPT-5.1 Codex', family: 'OpenAI', only: 'Azure', code: true, old: true },
  { id: 'openai/gpt-5.1-codex-mini', name: 'GPT-5.1 Codex Mini', family: 'OpenAI', only: 'Azure', code: true, old: true },
  { id: 'openai/gpt-5', name: 'GPT-5', family: 'OpenAI', only: 'Azure', old: true },
  { id: 'openai/gpt-5-mini', name: 'GPT-5 Mini', family: 'OpenAI', only: 'Azure', old: true },
  { id: 'openai/gpt-5-nano', name: 'GPT-5 Nano', family: 'OpenAI', only: 'Azure', old: true },
  { id: 'openai/gpt-4.1', name: 'GPT-4.1', family: 'OpenAI', only: 'Azure', old: true },
  { id: 'openai/gpt-4.1-mini', name: 'GPT-4.1 Mini', family: 'OpenAI', only: 'Azure', old: true },
  { id: 'openai/gpt-4.1-nano', name: 'GPT-4.1 Nano', family: 'OpenAI', only: 'Azure', old: true },
  { id: 'openai/gpt-4o', name: 'GPT-4o', family: 'OpenAI', only: 'Azure', old: true },
  { id: 'openai/gpt-4o-2024-08-06', name: 'GPT-4o (2024-08-06)', family: 'OpenAI', only: 'Azure', old: true },
  { id: 'openai/gpt-4o-2024-05-13', name: 'GPT-4o (2024-05-13)', family: 'OpenAI', only: 'Azure', old: true },
  { id: 'openai/gpt-4o-mini', name: 'GPT-4o mini', family: 'OpenAI', only: 'Azure', old: true },
  { id: 'perceptron/perceptron-mk1.5', name: 'Perceptron Mk1.5', family: 'Perceptron' },
  { id: 'perceptron/perceptron-mk1', name: 'Perceptron Mk1', family: 'Perceptron', old: true },
  { id: 'qwen/qwen3-235b-a22b-2507', name: 'Qwen3 235B (2507)', family: 'Qwen', old: true },
  { id: 'qwen/qwen3-next-80b-a3b-instruct', name: 'Qwen3 Next 80B', family: 'Qwen', old: true },
  { id: 'qwen/qwen3-coder', name: 'Qwen3 Coder 480B', family: 'Qwen', code: true, old: true },
  { id: 'qwen/qwen3-coder-30b-a3b-instruct', name: 'Qwen3 Coder 30B', family: 'Qwen', code: true, old: true },
  { id: 'qwen/qwen3-vl-235b-a22b-instruct', name: 'Qwen3-VL 235B', family: 'Qwen', old: true },
  { id: 'qwen/qwen3-vl-8b-instruct', name: 'Qwen3-VL 8B', family: 'Qwen', old: true },
  { id: 'qwen/qwen3-32b', name: 'Qwen3 32B', family: 'Qwen', old: true },
  { id: 'qwen/qwen3-30b-a3b-instruct-2507', name: 'Qwen3 30B (2507)', family: 'Qwen', old: true },
  { id: 'qwen/qwen3-30b-a3b', name: 'Qwen3 30B', family: 'Qwen', old: true },
  { id: 'qwen/qwen3-14b', name: 'Qwen3 14B', family: 'Qwen', old: true },
  { id: 'qwen/qwen-2.5-72b-instruct', name: 'Qwen2.5 72B', family: 'Qwen', old: true },
  { id: 'qwen/qwen-2.5-coder-32b-instruct', name: 'Qwen2.5 Coder 32B', family: 'Qwen', code: true, old: true },
  { id: 'qwen/qwen2.5-vl-72b-instruct', name: 'Qwen2.5-VL 72B', family: 'Qwen', old: true },
  { id: 'radixark/daisyrose-27b', name: 'DaisyRose 27B', family: 'RadixArk' },
  { id: 'rekaai/reka-flash-3', name: 'Reka Flash 3', family: 'Reka', old: true },
  { id: 'thinkingmachines/inkling', name: 'Inkling', family: 'Thinking Machines', old: true },
  { id: 'thinkingmachines/inkling-small', name: 'Inkling Small', family: 'Thinking Machines', old: true },
  { id: 'x-ai/grok-4.5', name: 'Grok 4.5', family: 'xAI', old: true },
  { id: 'x-ai/grok-4.3', name: 'Grok 4.3', family: 'xAI', old: true },
  { id: 'x-ai/grok-4.20', name: 'Grok 4.20', family: 'xAI', old: true },
  { id: 'xiaomi/mimo-v2.6-flash-mopd', name: 'MiMo V2.6 Flash MOPD', family: 'Xiaomi' },
  { id: 'z-ai/glm-5', name: 'GLM 5', family: 'Z.ai', old: true },
  { id: 'z-ai/glm-4.7-flash', name: 'GLM 4.7 Flash', family: 'Z.ai', old: true },
  { id: 'z-ai/glm-4.6', name: 'GLM 4.6', family: 'Z.ai', old: true },
];
export const SHIELDED_PREFIX = 'shielded/';
const MAX_OUT = 4096;
/** Prompt tokens the price of one message is set for (longer requests pay per 64 KiB on top, as everywhere). */
const TYPICAL_IN = 4000, TYPICAL_OUT = 1000;

export interface ShieldedModel extends ModelInfo { upstream: string; tags: string[]; inPerTok: number; outPerTok: number; /** S1-more: every strict-ZDR endpoint takes a reasoning setting */ reasoning?: boolean; /** S1-dev: every strict-ZDR endpoint takes tools (programs only) */ tools?: boolean; code?: boolean; recommended?: boolean; /** S1-all: shown under "Older models" */ older?: boolean }

/** The strict-ZDR endpoints of each starting model, from the public list. A model without one is not offered. */
export function fromZdrList(list: unknown, creditUsd: number, start = SHIELDED_START): ShieldedModel[] {
  const items: any[] = Array.isArray((list as any)?.data) ? (list as any).data : [];
  const out: ShieldedModel[] = [];
  for (const s of start) {
    const eps = items.filter((e) => e && e.model_id === s.id && e.safety_retention === false && typeof e.tag === 'string' && (e.status ?? 0) >= 0 && (!s.only || e.provider_name === s.only));
    if (!eps.length) continue;
    const price = (k: 'prompt' | 'completion') => Math.max(...eps.flatMap((e) => [Number(e.pricing?.[k]), ...((e.pricing?.overrides ?? []) as any[]).map((o) => Number(o?.[k]))]).filter((x) => Number.isFinite(x) && x >= 0));
    const inPerTok = price('prompt'), outPerTok = price('completion');
    if (!Number.isFinite(inPerTok) || !Number.isFinite(outPerTok) || inPerTok > 1e-3 || outPerTok > 1e-3) continue; // a broken price is no price
    const ctx = Math.min(...eps.map((e) => Number(e.context_length) || 0).filter((x) => x > 0));
    const maxOut = Math.min(MAX_OUT, ...eps.map((e) => Number(e.max_completion_tokens) || MAX_OUT).filter((x) => x > 0));
    const usd = TYPICAL_IN * inPerTok + Math.min(TYPICAL_OUT, maxOut) * outPerTok;
    const credits = Math.max(1, Math.ceil(usd / creditUsd));
    // per further 64 KiB (about 16k tokens) of request
    const per64k = Math.max(1, Math.ceil((16_000 * inPerTok) / creditUsd));
    out.push({ id: SHIELDED_PREFIX + s.id, name: s.name, provider: 'shielded', family: s.family, credits, creditsPer64k: per64k, context: Number.isFinite(ctx) ? ctx : 32_768, maxOutput: maxOut,
      upstream: s.id, tags: [...new Set(eps.map((e) => e.tag as string))], inPerTok, outPerTok,
      ...(eps.every((e) => Array.isArray(e.supported_parameters) && e.supported_parameters.includes('reasoning')) ? { reasoning: true } : {}),
      ...(eps.every((e) => Array.isArray(e.supported_parameters) && e.supported_parameters.includes('tools')) ? { tools: true } : {}), ...(s.code ? { code: true } : {}), ...(s.rec ? { recommended: true } : {}), ...(s.old ? { older: true } : {}) });
  }
  return out;
}

/** Upstream spend per UTC day, kept on disk so a restart does not reset it. Also counts the day's messages (invited and
 *  trial); when a day ends, `onDay` gets its totals once (the owner's daily line). */
export interface DayTotals { day: string; spent: number; messages: number; trial: number; cap: number }
export class SpendCap {
  private s: { day: string; spent: number; reserved: number; messages: number; trial: number };
  constructor(private file: string | undefined, readonly capUsd: number, private now = () => Date.now(), private onDay?: (t: DayTotals) => void) {
    let s: any;
    try { s = file ? JSON.parse(fs.readFileSync(file, 'utf8')) : undefined; } catch { /* none yet */ }
    // reservations of a stopped process are gone with it; its spend and counts stay
    this.s = { day: typeof s?.day === 'string' ? s.day : this.today(), spent: Number(s?.spent) || 0, reserved: 0, messages: Number(s?.messages) || 0, trial: Number(s?.trial) || 0 };
  }
  private today() { return new Date(this.now()).toISOString().slice(0, 10); }
  private roll() {
    const d = this.today();
    if (d === this.s.day) return;
    const prev = this.s;
    this.s = { day: d, spent: 0, reserved: 0, messages: 0, trial: 0 };
    this.save();
    if (prev.spent > 0 || prev.messages > 0) { try { this.onDay?.({ day: prev.day, spent: prev.spent, messages: prev.messages, trial: prev.trial, cap: this.capUsd }); } catch { /* the line is a convenience */ } }
  }
  private save() { if (!this.file) return; try { fs.mkdirSync(path.dirname(this.file), { recursive: true }); fs.writeFileSync(this.file + '.tmp', JSON.stringify({ day: this.s.day, spent: this.s.spent, messages: this.s.messages, trial: this.s.trial })); fs.renameSync(this.file + '.tmp', this.file); } catch { /* the in-memory count still holds */ } }
  /** False when this estimate would pass the cap. */
  reserve(usd: number): boolean { this.roll(); if (this.s.spent + this.s.reserved + usd > this.capUsd) return false; this.s.reserved += usd; return true; }
  /** Books the actual cost (or the estimate when the provider gave none). `answered`: a message reached the provider. */
  settle(reserved: number, actual: number, answered?: { trial: boolean }) {
    this.roll(); this.s.reserved = Math.max(0, this.s.reserved - reserved); this.s.spent += Math.max(0, actual);
    if (answered) { this.s.messages++; if (answered.trial) this.s.trial++; }
    this.save();
  }
  state() { this.roll(); return { day: this.s.day, spent: this.s.spent, reserved: this.s.reserved, cap: this.capUsd, messages: this.s.messages, trial: this.s.trial }; }
}

/** The owner's daily line (OWNER_TODO.md, its last section). */
export function dayLine(t: DayTotals): string {
  return `- ${t.day}: Shielded ${t.messages} message${t.messages === 1 ? '' : 's'} (${t.messages - t.trial} invited, ${t.trial} trial), ${t.spent.toFixed(3)} USD upstream of the ${t.cap} USD daily cap\n`;
}
export const DAILY_HEADING = '## Shielded daily (written by the gateway after each UTC day)';
/** S1-terms: OpenRouter asked to be told before very high volume. A day with 10 times the messages of the 7 days
 *  before it (their average, at least GROWTH_FLOOR so a quiet week does not raise it at 10 messages) gets a warning
 *  line under its daily line. Read from the daily lines already in the file, so it holds across restarts. */
export const GROWTH_FLOOR = 10;
export function growthWarning(cur: string, t: DayTotals): string | undefined {
  const before = [...cur.matchAll(/^- (\d{4}-\d{2}-\d{2}): Shielded (\d+) message/gm)].filter((m) => m[1] < t.day).slice(-7).map((m) => Number(m[2]));
  if (!before.length) return undefined;
  const avg = before.reduce((a, b) => a + b, 0) / before.length;
  if (t.messages < 10 * Math.max(avg, GROWTH_FLOOR)) return undefined;
  return `- WARNING ${t.day}: Shielded volume ${t.messages} messages, ${Math.floor(t.messages / Math.max(avg, 1))} times the average of the ${before.length} day${before.length === 1 ? '' : 's'} before (${avg.toFixed(1)}). OpenRouter asked to be told before very high volume: write to them (S1-terms).\n`;
}
export function appendDayLine(file: string, t: DayTotals) {
  let cur = ''; try { cur = fs.readFileSync(file, 'utf8'); } catch { /* new file */ }
  if (cur.includes(`- ${t.day}: Shielded `)) return; // once per day, also across restarts
  const add = (cur.includes(DAILY_HEADING) ? '' : `${cur.endsWith('\n') || !cur ? '' : '\n'}\n${DAILY_HEADING}\n\n`) + dayLine(t) + (growthWarning(cur, t) ?? '');
  fs.appendFileSync(file, add);
}

export interface ShieldedOpts { key: () => string | undefined; /** S1f: the issuer of bought Shielded credits (SHIELDED_CREDIT_ORIGIN); without it every request is refused */ credits?: CreditIssuer; /** S1d part 2: invite tickets; without them every request is refused */ tickets?: Tickets; /** S1-trial: public free trial (off unless R0_SHIELDED_TRIAL=1) */ trial?: ShieldedTrial; /** S1-open: true while the owner's stop file exists (tools/trial-off.sh): the trial is closed at once */ trialOff?: () => boolean; /** the owner's daily line goes here (OWNER_TODO.md) */ dailyFile?: string; /** tests and demo stacks: another starting list */ start?: typeof SHIELDED_START; creditUsd: number; capUsd?: number; dataDir?: string; fetchImpl?: typeof fetch; now?: () => number; refreshMs?: number;
  /** S1-seal (prepared, off): the forwarder in a CPU enclave. With it, a request marked x-r0-sealed is passed on still
   *  sealed, so the gateway never reads it (forwarder.ts). The gateway keeps credits, tickets, trial and the cap. */
  seal?: SealTarget;
  /** S1-dev: Shielded for programs (SDK, local endpoint, r0 code). Off unless given; `off` is the owner's stop file. */
  programs?: ProgramsOpts }
export interface ProgramsOpts { tickets: CreditIssuer; /** their own daily cap, inside the total one (default 2 USD) */ capUsd?: number; off?: () => boolean }
/** S1-dev: the most program tickets one request may carry (one per 64 KiB, so 1 MiB). */
export const PROGRAM_MAX_TICKETS = 16;
export const PROGRAM_PIECE = 64 * 1024;
export interface SealTarget { url: string; token: () => string | undefined }

export class ShieldedService {
  private list: ShieldedModel[] = [];
  private at = 0;
  readonly cap: SpendCap;
  /** S1-dev: programs' own daily cap; a program message reserves on both */
  readonly programCap: SpendCap;
  private f: typeof fetch;
  constructor(private o: ShieldedOpts) {
    this.cap = new SpendCap(o.dataDir ? path.join(o.dataDir, 'shielded-spend.json') : undefined, o.capUsd ?? 5, o.now, o.dailyFile ? (t) => appendDayLine(o.dailyFile!, t) : undefined);
    this.programCap = new SpendCap(o.dataDir ? path.join(o.dataDir, 'shielded-program-spend.json') : undefined, o.programs?.capUsd ?? 2, o.now);
    this.f = o.fetchImpl ?? fetch;
  }
  models(): ShieldedModel[] { return this.list; }
  tickets(): Tickets | undefined { return this.o.tickets; }
  credits(): CreditIssuer | undefined { return this.o.credits; }
  trial(): ShieldedTrial | undefined { return this.o.trial; }
  /** The trial when it is open now: built, switched on, and not stopped by the owner's stop file. */
  trialOpen(): ShieldedTrial | undefined { return this.o.trial && !this.o.trialOff?.() ? this.o.trial : undefined; }
  /** S1-dev: the program ticket issuer when Shielded for programs is open now (built, and not stopped by the owner). */
  programsOpen(): CreditIssuer | undefined { return this.o.programs && !this.o.programs.off?.() ? this.o.programs.tickets : undefined; }
  /** Re-reads the strict-ZDR list. A failed read keeps the last list for up to 3 hours, then offers nothing. */
  async refresh(): Promise<void> {
    const now = (this.o.now ?? Date.now)();
    this.cap.state(); // rolls the day over (and writes the daily line) even on a day without messages
    try {
      const r = await this.f(ZDR_LIST, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
      if (!r.ok) throw new Error(`zdr list ${r.status}`);
      this.list = fromZdrList(await r.json(), this.o.creditUsd, this.o.start);
      this.at = now;
      log({ event: 'shielded_list', count: this.list.length });
    } catch (e: any) {
      if (now - this.at > 3 * 3600_000) this.list = [];
      log({ event: 'shielded_list_error', reason: String(e?.message ?? e).slice(0, 80) });
    }
  }
  start(): () => void { void this.refresh(); const t = setInterval(() => void this.refresh(), this.o.refreshMs ?? 3600_000); t.unref?.(); return () => clearInterval(t); }

  /** POST /v1/shielded: { model, messages, max_tokens } through the relay, paid with blind credits. */
  async handle(r: Req, maxBody: number): Promise<Res> {
    if (r.via !== 'ohttp') return json(403, { error: 'only through the relay' });
    if (r.body.length > maxBody) return json(413, { error: 'message too large' });
    const sealed = r.headers['x-r0-sealed'] === '1';
    if (sealed && !this.o.seal) return json(404, { error: 'the sealed Shielded path is not open' });
    let b: any = {};
    if (!sealed) try { b = JSON.parse(new TextDecoder().decode(r.body)); } catch { return json(400, { error: 'bad json' }); }
    const m = this.list.find((x) => x.id === (sealed ? r.headers['x-r0-model'] : b?.model));
    if (!m) return json(404, { error: 'unknown model' });
    // S1-seal: the gateway cannot read a sealed body; the forwarder checks the messages and that the model inside matches
    if (r.headers['x-r0-program'] !== undefined) return sealed ? json(400, { error: 'programs do not use the sealed path' }) : this.programMessage(r, m, b);
    const msgs = sealed ? undefined : cleanMessages(b.messages);
    if (!sealed && !msgs) return json(400, { error: 'messages must be text with roles system, user and assistant' });
    if (r.headers['x-r0-trial'] !== undefined) return this.trialMessage(r, m, msgs, b.max_tokens);
    const maxTokens = Number.isSafeInteger(b.max_tokens) && b.max_tokens > 0 ? Math.min(b.max_tokens, m.maxOutput) : m.maxOutput;
    const tokens = (r.headers['x-r0-credits'] ?? '').split(',').filter(Boolean);
    const need = creditsFor(m.credits, r.body.length, m.creditsPer64k);
    if (tokens.length !== need) return json(402, { error: `this message needs ${need} credit(s)`, credits: need });
    // S1d part 2: one invite ticket per request besides the credits (shieldedTickets.ts). Unlinkable to the code.
    const tk = this.o.tickets, issuer = this.o.credits;
    if (!tk || !issuer) return json(503, { error: 'Shielded models are not available right now, your credits were not used' });
    const ticket = r.headers['x-r0-ticket'] ?? '';
    if (!ticket || ticket.includes(',')) return json(401, { error: 'Shielded models are invite-only: this message needs one invite ticket.', ticket: 'missing' });
    const key = this.o.key();
    if (!key) return json(503, { error: 'Shielded models are not available right now, your credits were not used' });
    const est = estimateUsd(m, r.body.length, maxTokens);
    if (!this.cap.reserve(est)) { log({ event: 'shielded_cap' }); return json(503, { error: 'Shielded models have reached their limit for today, your credits were not used. Verified models are not affected.' }); }
    const tred = await tk.issuer.redeem([ticket]);
    if (!tred.ok) { this.cap.settle(est, 0); return json(401, { error: `The invite ticket was refused (${tred.reason}).`, ticket: 'refused' }); }
    const red = await issuer.redeem(tokens);
    if (!red.ok) { tk.issuer.release(tred.ids!); this.cap.settle(est, 0); return json(402, { error: red.reason }); }
    const back = () => { issuer.release(red.ids!); tk.issuer.release(tred.ids!); };
    return this.send(m, msgs, maxTokens, est, back, false, r);
  }

  /** S1-trial: one trial token pays for the whole message; trial models only, short answers, first 64 KiB only. */
  private async trialMessage(r: Req, m: ShieldedModel, msgs: { role: string; content: string }[] | undefined, askedMax: unknown): Promise<Res> {
    const trial = this.trialOpen();
    if (!trial) return json(404, { error: 'The free Shielded trial is not open. Shielded models are invite-only for now.' });
    if (!trial.allows(m)) return json(403, { error: `${m.name} is not in the free trial. Pick a cheaper Shielded model, or use an invite.`, trial: 'model' });
    if (r.body.length > TRIAL_MAX_BODY) return json(413, { error: 'This message is too long for the free trial (64 KB).' });
    const tok = r.headers['x-r0-trial'] ?? '';
    if (!tok || tok.includes(',') || r.headers['x-r0-credits'] || r.headers['x-r0-ticket']) return json(400, { error: 'a trial message carries exactly one trial token and nothing else' });
    const key = this.o.key();
    if (!key) return json(503, { error: 'Shielded models are not available right now, your trial message was not used' });
    const maxTokens = Math.min(TRIAL_MAX_OUTPUT, m.maxOutput, Number.isSafeInteger(askedMax) && (askedMax as number) > 0 ? (askedMax as number) : TRIAL_MAX_OUTPUT);
    const est = estimateUsd(m, r.body.length, maxTokens);
    if (!this.cap.reserve(est)) { log({ event: 'shielded_cap' }); return json(503, { error: 'Shielded models have reached their limit for today, your trial message was not used. Verified models are not affected.' }); }
    const red = await trial.issuer.redeem([tok]);
    if (!red.ok) { this.cap.settle(est, 0); return json(402, { error: `The trial token was refused (${red.reason}).`, trial: 'refused' }); }
    return this.send(m, msgs, maxTokens, est, () => trial.issuer.release(red.ids!), true, r);
  }

  /** S1-dev: a program message (SDK, local endpoint, r0 code). Pays with program tickets only (one per 64 KiB; they come
   *  from an invite code, so test USDC never pays for Shielded here); counts on the program cap and the total cap. The
   *  request is rebuilt from fixed fields: text messages, and for models that take them, function tools and their
   *  calls and results. Nothing else of the body reaches the provider. */
  private async programMessage(r: Req, m: ShieldedModel, b: any): Promise<Res> {
    const issuer = this.programsOpen();
    if (!issuer) return json(404, { error: 'Shielded models are not open to programs right now. Verified models are not affected.', program: 'closed' });
    const toks = (r.headers['x-r0-program'] ?? '').split(',').filter(Boolean);
    if (r.headers['x-r0-credits'] || r.headers['x-r0-ticket'] || r.headers['x-r0-trial']) return json(400, { error: 'a program message carries program tickets and nothing else' });
    const need = Math.max(1, Math.ceil(r.body.length / PROGRAM_PIECE));
    if (need > PROGRAM_MAX_TICKETS) return json(413, { error: `this request is too large for Shielded (at most ${PROGRAM_MAX_TICKETS * 64} KB)` });
    if (toks.length !== need) return json(402, { error: `this request needs ${need} program ticket(s)`, tickets: need });
    const req = programRequest(b, m);
    if (typeof req === 'string') return json(400, { error: req });
    const key = this.o.key();
    if (!key) return json(503, { error: 'Shielded models are not available right now, your tickets were not used' });
    const est = estimateUsd(m, r.body.length, req.maxTokens);
    if (!this.programCap.reserve(est)) { log({ event: 'shielded_cap', reason: 'program' }); return json(503, { error: 'Shielded models have reached their limit for programs today, your tickets were not used. Verified models are not affected.' }); }
    if (!this.cap.reserve(est)) { this.programCap.settle(est, 0); log({ event: 'shielded_cap' }); return json(503, { error: 'Shielded models have reached their limit for today, your tickets were not used. Verified models are not affected.' }); }
    const red = await issuer.redeem(toks);
    if (!red.ok) { this.cap.settle(est, 0); this.programCap.settle(est, 0); return json(402, { error: `The program tickets were refused (${red.reason}).`, program: 'refused' }); }
    return this.send(m, req.messages as any, req.maxTokens, est, () => issuer.release(red.ids!), false, r, { tools: req.tools, toolChoice: req.toolChoice, cap2: this.programCap });
  }

  private sendSealed(m: ShieldedModel, r: Req, maxTokens: number, est: number, back: () => void, trial: boolean): Promise<Res> {
    return sendSealedTo({ cap: this.cap, seal: this.o.seal! }, m, r, maxTokens, est, back, trial);
  }
  /** S1-seal: GET /v1/shielded/seal?nonce= passes the forwarder's attestation document on (the device checks it). */
  async sealAttestation(r: Req): Promise<Res> {
    if (!this.o.seal) return json(404, { error: 'the sealed Shielded path is not open' });
    const nonce = r.query.get('nonce') ?? '';
    if (!/^[0-9a-f]{64}$/.test(nonce)) return json(400, { error: 'nonce must be 32 bytes hex' });
    try {
      const a = await this.f(new URL(`/attestation?nonce=${nonce}`, this.o.seal.url).toString(), { signal: AbortSignal.timeout(20_000) });
      return json(a.ok ? 200 : 502, a.ok ? await a.json() : { error: 'forwarder unavailable' });
    } catch { return json(502, { error: 'forwarder unavailable' }); }
  }
  sealOpen(): boolean { return !!this.o.seal; }
  private async send(m: ShieldedModel, msgs: { role: string; content: string }[] | undefined, maxTokens: number, est: number, back0: () => void, trial: boolean, r: Req, prog?: { tools?: unknown[]; toolChoice?: string; cap2: SpendCap }): Promise<Res> {
    if (!msgs) return this.sendSealed(m, r, maxTokens, est, back0, trial);
    // S1-dev: a program message is booked on the program cap too (released on failure, the actual cost after the answer)
    const back = prog ? () => { back0(); prog.cap2.settle(est, 0); } : back0;
    const key = this.o.key()!;
    const t0 = Date.now();
    let up: Response;
    try {
      up = await this.f(CHAT_URL, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', ...ATTRIBUTION },
        // No `user`; referer and title are the same fixed values for everyone (S1-terms): nothing that tells requests
        // apart. zdr + pinned strict endpoints, no fallbacks.
        body: JSON.stringify({ model: m.upstream, messages: msgs, stream: true, max_tokens: maxTokens, usage: { include: true },
          ...(prog?.tools ? { tools: prog.tools, tool_choice: prog.toolChoice ?? 'auto' } : {}),
          provider: { zdr: true, data_collection: 'deny', only: m.tags, allow_fallbacks: false } }),
        signal: AbortSignal.timeout(300_000),
      });
    } catch (e: any) {
      back(); this.cap.settle(est, 0);
      log({ event: 'shielded_error', reason: String(e?.name ?? 'error').slice(0, 40) });
      return json(502, { error: trial ? 'provider unavailable, your trial message was not used' : 'provider unavailable, your credits and ticket were not used' });
    }
    if (!up.ok || !up.body) {
      back(); this.cap.settle(est, 0);
      log({ event: 'shielded_status', status: up.status });
      return json(up.status === 429 ? 503 : 502, { error: trial ? 'provider unavailable, your trial message was not used' : 'provider unavailable, your credits and ticket were not used' });
    }
    const cap = this.cap, cap2 = prog?.cap2;
    const body = up.body;
    // The answer is passed on as minimal OpenAI-style chunks: text deltas and the end. Provider names, ids and the cost
    // stay here (the cost is booked against the cap).
    const stream = (async function* () {
      let cost: number | undefined, buf = '', bytes = 0, done = false;
      const enc = new TextEncoder(), dec = new TextDecoder();
      const reader = body.getReader();
      try {
        while (!done) {
          const { value, done: end } = await reader.read();
          if (end) break;
          bytes += value.length;
          buf += dec.decode(value, { stream: true });
          let i: number;
          while ((i = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
            if (!line.startsWith('data:')) continue;
            const data = line.slice(5).trim();
            if (data === '[DONE]') { done = true; break; }
            let j: any; try { j = JSON.parse(data); } catch { continue; }
            if (typeof j?.usage?.cost === 'number') cost = j.usage.cost;
            const delta = j?.choices?.[0]?.delta?.content, fin = j?.choices?.[0]?.finish_reason, rs = j?.choices?.[0]?.delta?.reasoning;
            // U-shieldthink: the reasoning goes on as text only (no provider fields), so the device can show that the model thinks
            if (typeof rs === 'string' && rs) yield enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { reasoning: rs } }] })}\n\n`);
            if (typeof delta === 'string' && delta) yield enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: delta } }] })}\n\n`);
            // S1-dev: pieces of tool calls (programs with tools only), rebuilt from their fixed fields
            const tcs = cap2 ? toolCallDeltas(j?.choices?.[0]?.delta?.tool_calls) : undefined;
            if (tcs) yield enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: tcs } }] })}\n\n`);
            if (typeof fin === 'string' && fin) yield enc.encode(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: fin === 'length' ? 'length' : cap2 && fin === 'tool_calls' ? 'tool_calls' : 'stop' }] })}\n\n`);
          }
        }
        yield enc.encode('data: [DONE]\n\n');
      } finally {
        reader.cancel().catch(() => {});
        cap.settle(est, cost ?? est, { trial });
        cap2?.settle(est, cost ?? est);
        log({ event: 'shielded_done', ms: Date.now() - t0, bytes, ...(trial ? { reason: 'trial' } : {}) });
      }
    })();
    return { status: 200, headers: { 'content-type': 'text/event-stream' }, stream };
  }
}

/** S1-seal: pass a sealed request on to the forwarder and its sealed answer back. Only the cost (a trailer) is read. */
async function postSealed(url: string, headers: Record<string, string>, body: Uint8Array): Promise<{ status: number; headers: http.IncomingHttpHeaders; res: http.IncomingMessage }> {
  const u = new URL(url);
  return new Promise((resolve, reject) => {
    const q = (u.protocol === 'https:' ? https : http).request(u, { method: 'POST', headers: { ...headers, 'content-length': String(body.length) }, timeout: 300_000 }, (res) => resolve({ status: res.statusCode ?? 502, headers: res.headers, res }));
    q.on('error', reject); q.on('timeout', () => q.destroy(new Error('timeout')));
    q.end(body);
  });
}
export interface SealedSend { cap: SpendCap; seal: SealTarget }
export async function sendSealedTo(o: SealedSend, m: ShieldedModel, r: Req, maxTokens: number, est: number, back: () => void, trial: boolean): Promise<Res> {
  const token = o.seal.token(), t0 = Date.now();
  const fail = (status: number, why: string) => { back(); o.cap.settle(est, 0); log({ event: 'shielded_seal_error', reason: why }); return json(status, { error: trial ? 'provider unavailable, your trial message was not used' : 'provider unavailable, your credits and ticket were not used' }); };
  if (!token) return fail(503, 'no token');
  let up;
  try {
    up = await postSealed(new URL('/v1/shielded', o.seal.url).toString(), { 'content-type': 'application/octet-stream', 'ehbp-encapsulated-key': r.headers['ehbp-encapsulated-key'] ?? '',
      'x-r0-gateway': token, 'x-r0-model': m.id, 'x-r0-upstream': m.upstream, 'x-r0-only': m.tags.join(','), 'x-r0-max-tokens': String(maxTokens) }, r.body);
  } catch (e: any) { return fail(502, String(e?.message ?? 'error').slice(0, 40)); }
  if (up.status !== 200) {
    let detail = ''; for await (const c of up.res) detail += c; // the forwarder's errors are plain JSON without content
    back(); o.cap.settle(est, 0); log({ event: 'shielded_seal_status', status: up.status });
    let msg: string | undefined; try { msg = JSON.parse(detail).error; } catch { /* not json */ }
    return json(up.status === 400 ? 400 : up.status === 503 ? 503 : 502, { error: up.status === 400 && msg ? msg : trial ? 'provider unavailable, your trial message was not used' : 'provider unavailable, your credits and ticket were not used' });
  }
  const res = up.res, cap = o.cap;
  const stream = (async function* () {
    let bytes = 0;
    try { for await (const c of res) { bytes += c.length; yield new Uint8Array(c as Buffer); } }
    finally {
      const c = Number(res.trailers['x-r0-cost']);
      cap.settle(est, Number.isFinite(c) && c >= 0 ? c : est, { trial }); // no cost reported: the estimate is booked
      log({ event: 'shielded_done', reason: trial ? 'sealed trial' : 'sealed', ms: Date.now() - t0, bytes });
    }
  })();
  return { status: 200, headers: { 'content-type': 'application/octet-stream', 'ehbp-response-nonce': String(up.headers['ehbp-response-nonce'] ?? '') }, stream };
}

/** The upper bound of what one request can cost: every body byte a token, plus the full output. */
export function estimateUsd(m: Pick<ShieldedModel, 'inPerTok' | 'outPerTok'>, bodyBytes: number, maxTokens: number): number {
  return bodyBytes * m.inPerTok + maxTokens * m.outPerTok;
}

/** Text messages only, at most one leading system message. */
export function cleanMessages(x: unknown): { role: 'system' | 'user' | 'assistant'; content: string }[] | undefined {
  if (!Array.isArray(x) || !x.length || x.length > 2000) return undefined;
  const out: { role: 'system' | 'user' | 'assistant'; content: string }[] = [];
  for (const [i, m] of x.entries()) {
    if (!m || typeof m !== 'object' || typeof m.content !== 'string' || !['system', 'user', 'assistant'].includes(m.role)) return undefined;
    if (m.role === 'system' && i > 0) return undefined;
    out.push({ role: m.role, content: m.content });
  }
  return out[out.length - 1].role === 'user' ? out : undefined;
}

/** S1-dev: a program request rebuilt from fixed fields, or the reason it is refused. Tools only as functions with a
 *  plain name, a description and a JSON schema; their calls and results only as the OpenAI shape. No other option of
 *  the body (provider, route, models, transforms, plugins, user, temperature, ...) is read. */
export function programRequest(b: any, m: ShieldedModel): { messages: unknown[]; maxTokens: number; tools?: unknown[]; toolChoice?: 'auto' | 'none' | 'required' } | string {
  const maxTokens = Number.isSafeInteger(b?.max_tokens) && b.max_tokens > 0 ? Math.min(b.max_tokens, m.maxOutput) : m.maxOutput;
  let tools: unknown[] | undefined;
  if (b?.tools !== undefined) {
    if (!m.tools) return `${m.name} does not take tools in Shielded mode`;
    tools = cleanTools(b.tools);
    if (!tools) return 'tools must be up to 64 functions with a name (letters, digits, _ and -), a description and a JSON schema';
  }
  const tc = b?.tool_choice;
  if (tc !== undefined && !(tools && ['auto', 'none', 'required'].includes(tc))) return 'tool_choice must be auto, none or required, with tools';
  const messages = cleanProgramMessages(b?.messages, !!tools);
  if (!messages) return tools ? 'messages must be text with roles system, user, assistant and tool (tool calls as functions)' : 'messages must be text with roles system, user and assistant';
  return { messages, maxTokens, ...(tools ? { tools, toolChoice: tc ?? 'auto' } : {}) };
}
const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;
export function cleanTools(x: unknown): unknown[] | undefined {
  if (!Array.isArray(x) || !x.length || x.length > 64) return undefined;
  const out: unknown[] = [];
  for (const t of x) {
    const f = t?.type === 'function' ? t.function : undefined;
    if (!f || typeof f.name !== 'string' || !TOOL_NAME.test(f.name)) return undefined;
    if (f.description !== undefined && (typeof f.description !== 'string' || f.description.length > 4000)) return undefined;
    if (f.parameters !== undefined && (!f.parameters || typeof f.parameters !== 'object' || Array.isArray(f.parameters) || JSON.stringify(f.parameters).length > 16_000)) return undefined;
    out.push({ type: 'function', function: { name: f.name, ...(f.description !== undefined ? { description: f.description } : {}), ...(f.parameters !== undefined ? { parameters: JSON.parse(JSON.stringify(f.parameters)) } : {}) } });
  }
  return out;
}
/** Text messages; with tools also assistant tool calls and tool results. At most one leading system message. */
export function cleanProgramMessages(x: unknown, tools: boolean): unknown[] | undefined {
  if (!tools) return cleanMessages(x);
  if (!Array.isArray(x) || !x.length || x.length > 2000) return undefined;
  const out: unknown[] = [];
  for (const [i, m] of x.entries()) {
    if (!m || typeof m !== 'object') return undefined;
    if (m.role === 'system' && i > 0) return undefined;
    if (m.role === 'tool') {
      if (typeof m.tool_call_id !== 'string' || m.tool_call_id.length > 128 || typeof m.content !== 'string') return undefined;
      out.push({ role: 'tool', tool_call_id: m.tool_call_id, content: m.content }); continue;
    }
    if (m.role === 'assistant' && m.tool_calls !== undefined) {
      if (!Array.isArray(m.tool_calls) || !m.tool_calls.length || m.tool_calls.length > 64 || !(m.content === null || m.content === undefined || typeof m.content === 'string')) return undefined;
      const calls = [];
      for (const c of m.tool_calls) {
        if (typeof c?.id !== 'string' || c.id.length > 128 || c.type !== 'function' || typeof c.function?.name !== 'string' || !TOOL_NAME.test(c.function.name) || typeof c.function.arguments !== 'string') return undefined;
        calls.push({ id: c.id, type: 'function', function: { name: c.function.name, arguments: c.function.arguments } });
      }
      out.push({ role: 'assistant', content: typeof m.content === 'string' ? m.content : null, tool_calls: calls }); continue;
    }
    if (typeof m.content !== 'string' || !['system', 'user', 'assistant'].includes(m.role)) return undefined;
    out.push({ role: m.role, content: m.content });
  }
  const last: any = out[out.length - 1];
  return last.role === 'user' || last.role === 'tool' ? out : undefined;
}
/** Pieces of streamed tool calls, only index, id, type and the function's name and arguments. */
export function toolCallDeltas(x: unknown): unknown[] | undefined {
  if (!Array.isArray(x) || !x.length) return undefined;
  const out = x.filter((c) => c && Number.isSafeInteger(c.index)).map((c) => ({ index: c.index, ...(typeof c.id === 'string' ? { id: c.id } : {}), ...(c.type === 'function' ? { type: 'function' } : {}),
    ...(c.function && typeof c.function === 'object' ? { function: { ...(typeof c.function.name === 'string' ? { name: c.function.name } : {}), ...(typeof c.function.arguments === 'string' ? { arguments: c.function.arguments } : {}) } } : {}) }));
  return out.length ? out : undefined;
}

/** Created only when switched on (key file + R0_SHIELDED=1). */
export function shieldedSwitchedOn(secretsDir: string): boolean { return process.env.R0_SHIELDED === '1' && fs.existsSync(path.join(secretsDir, 'shielded.env')); }
export function shieldedFromEnv(secretsDir: string, readEnv: (f: string) => Record<string, string | undefined>, o: Omit<ShieldedOpts, 'key'>): ShieldedService | undefined {
  const file = path.join(secretsDir, 'shielded.env');
  if (!shieldedSwitchedOn(secretsDir)) return undefined;
  return new ShieldedService({ ...o, key: () => readEnv(file).OPENROUTER_API_KEY });
}

/** Demo stacks (R0_DEMO_SHIELDED=1): a simulated aggregator inside the gateway. It answers with what it received:
 *  the placeholders it saw and whether any e-mail address or long number reached it, so a test can check the swap. */
export const DEMO_SHIELDED_START = [{ id: 'r0-demo/shielded-sim', name: 'Shielded demo (simulated)', family: 'Demo' }];
/** S1-more: demo stacks with R0_DEMO_MANY=1 list 12 simulated Shielded models (8 recommended, 1 older, 2 makers, coding and
 *  thinking ones), so the picker's "Show all" and filters can be tested. */
export const DEMO_SHIELDED_MANY: typeof SHIELDED_START = [{ ...DEMO_SHIELDED_START[0], rec: true },
  ...Array.from({ length: 11 }, (_, i) => ({ id: `r0-demo/shielded-sim-${i + 2}`, name: `Shielded sim ${i + 2}${i === 9 ? ' Coder' : ''}`, family: i % 2 ? 'Demo B' : 'Demo', ...(i < 7 ? { rec: true as const } : {}), ...(i === 9 ? { code: true as const } : {}), ...(i === 8 ? { old: true as const } : {}) }))]; // S1-all: sim 10 is an "older" one
export function demoShieldedFetch(): typeof fetch {
  return (async (url: any, init?: any) => {
    if (String(url) === ZDR_LIST) return new Response(JSON.stringify({ data: DEMO_SHIELDED_MANY.map((m, i) => ({ model_id: m.id, provider_name: 'Demo', tag: 'demo', safety_retention: false, status: 0, context_length: 32768, max_completion_tokens: 1024, pricing: i === 11 ? { prompt: '0.00001', completion: '0.00004' } : { prompt: '0.0000001', completion: '0.0000004' }, ...(i % 3 === 1 ? { supported_parameters: ['reasoning', 'max_tokens'] } : {}) })) })); // the last one costs 80 credits: outside the free trial
    const b = JSON.parse(init.body);
    const last = String(b.messages[b.messages.length - 1].content);
    const seen = [...new Set(last.match(/\[[A-Z_]+_\d+\]/g) ?? [])];
    const leak = /[^\s@\[\]]+@[^\s@]+\.[a-z]{2,}/i.test(last) || /\d{4}[ -]?\d{4}[ -]?\d{4}/.test(last);
    const notes = b.messages.some((m: any) => String(typeof m.content === 'string' ? m.content : JSON.stringify(m.content)).includes('Notes the user saved in r0 memory')); // U-shieldmemory
    const text = `Simulated provider. Placeholders I received: (${seen.join(', ') || 'none'}). ${leak ? 'I can see an e-mail address or a long number.' : 'I see no e-mail address or long number.'} ${notes ? 'Memory notes reached me.' : 'No memory notes reached me.'} Reply to ${seen[0] ?? 'you'}.`;
    const pieces = text.match(/.{1,7}/gs) ?? [];
    // "#reasoning": the model thinks first (U-shieldthink), naming the first placeholder so the device restores it there too
    const think = last.includes('#reasoning') ? [`I am thinking about ${seen[0] ?? 'this'} `, 'for a moment.'].map((r) => `data: ${JSON.stringify({ choices: [{ delta: { reasoning: r } }] })}\n\n`).join('') : '';
    const sse = think + pieces.map((p) => `data: ${JSON.stringify({ id: 'gen-demo', provider: 'Demo', choices: [{ delta: { content: p } }] })}\n\n`).join('')
      + `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { cost: 0.00001 } })}\n\ndata: [DONE]\n\n`;
    return new Response(sse, { headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
}
