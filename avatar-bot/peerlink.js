// 主機與側拍手機共用：PeerJS 載入與房間代碼前綴
const PEER_JS = 'https://cdn.jsdelivr.net/npm/peerjs@1.5.5/dist/peerjs.min.js';
export const PEER_PREFIX = 'yen-avatarbot-';

export function loadPeer() {
  if (window.Peer) return Promise.resolve(window.Peer);
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = PEER_JS; s.onload = () => res(window.Peer); s.onerror = rej;
    document.head.appendChild(s);
  });
}
