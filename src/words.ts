/** The desktop's own words (tray, her right-click menu, errors): Japanese on a Japanese system, else English. */
const en = {
  openNimbi: 'Open nimbi',
  putOut: 'Put her outside',
  bringIn: 'Bring her into nimbi',
  hide: 'Hide her',
  show: 'Show her',
  onTop: 'Always on top',
  size: 'Size',
  small: 'Small',
  medium: 'Medium',
  large: 'Large',
  logFolder: 'Open the log folder',
  quit: 'Quit',
  coreStopped: (code: string, dir: string) => `The core stopped (${code}). The log is in ${dir}.`,
  cannotStart: 'This character could not start.',
  goBack: 'Go back to the one before',
  quit2: 'Quit',
  cannotRun: 'nimbi could not start',
  stoppedTitle: 'nimbi stopped',
  close: 'Close',
};
export type DesktopWords = typeof en;
const ja: DesktopWords = {
  openNimbi: 'nimbi を開く',
  putOut: '外に出す',
  bringIn: 'nimbi の中に入れる',
  hide: '隠す',
  show: '表示する',
  onTop: '常に手前に表示',
  size: '大きさ',
  small: '小',
  medium: '中',
  large: '大',
  logFolder: 'ログのフォルダを開く',
  quit: '終了',
  coreStopped: (code, dir) => `nimbi の本体が止まりました（${code}）。ログは ${dir} にあります。`,
  cannotStart: 'このキャラクターは起動できませんでした。',
  goBack: '前のキャラクターに戻る',
  quit2: '終了',
  cannotRun: 'nimbi を起動できませんでした',
  stoppedTitle: 'nimbi が止まりました',
  close: '閉じる',
};

export function desktopWords(locale: string): DesktopWords {
  return locale.toLowerCase().startsWith('ja') ? ja : en;
}
