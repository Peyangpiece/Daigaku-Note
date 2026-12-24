// iPad の版の購入（StoreKit。ipad/ios/App/App/LitePlugin.swift）。createLite（main/lite.js）の store の形にする
import {LITE_PRODUCT} from '../shared/lite.js';

export function createIpadStore(plugin) {
  const product = LITE_PRODUCT;
  return {
    price: async () => (await plugin.price({product}))?.price ?? null,
    buy: (token) => plugin.buy({product, token}),
    restore: async () => (await plugin.restore({product})).transactions,
    pending: async () => (await plugin.pending({product})).transactions,
    finish: (transaction) => plugin.finish({transaction}),
    manage: () => plugin.manage(),
    listen: (fn) => void plugin.addListener('transaction', fn)
  };
}
