// GitHub Pages 不能自訂回應標頭，因此由 Service Worker 補上，讓處理器模式可以使用多個核心。
// 第一次開啟會自動重新整理一次；失敗時仍可使用，只是處理器模式比較慢。
if (!window.crossOriginIsolated && window.isSecureContext && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').then(() => navigator.serviceWorker.ready).then(() => {
    if (sessionStorage.getItem('isolated')) return;
    sessionStorage.setItem('isolated', '1');
    location.reload();
  }).catch(() => {});
}
