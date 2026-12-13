// iPad のアプリ：Claude の SDK が読む standardwebhooks（ウェブフックの署名の確かめ）の代わり。iPad では使わない
export class Webhook {
  constructor() {
    throw new Error('iPad ではウェブフックを使いません');
  }
}
