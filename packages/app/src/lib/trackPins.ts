// TRACK-zk: SHA-256 of the files under /track/ (from tools/track-assets.mjs). The page refuses any file that differs.
export const TRACK_PINS = {
  circuit: 'e868615690b1503cc76b54928e9aa6f0d9b5cdd4a3d84bf820cecc03f1d9475c',
  vk: '605c0fe6aac4b92445689e12f40126a4b3abccd4fbbaf8a746e768907295814f',
  g1: '2d9fc346188f2429e9ca7451304df83700ba1f0352183aa7643fb97ecc1e4566',
  g2: '01797bfc4de5a96f0e516a9ea4537d18786dc30cb991aca4274c95822b69c32f',
  // the prover's WebAssembly, taken out of the pinned npm package at build time (vite.config.ts trackAssets)
  wasm: '76f63a0d6698d43df19e4598c1eb67170d9993c9db2dc990ccd17a99d04c457a',
  // /track/lists/index.json from tools/track-list.mjs build (each list file's SHA-256 is in the index)
  lists: '39e4e0ed97d7e77ac41ba761c88b93452069755ad2687f2ccd2c26c302bbc697',
} as const;
export const TRACK_POINTS = 2 ** 16;
