// 側拍影片點對點傳檔：用一條「可靠、有順序」的 PeerJS 連線（raw），分塊傳 ArrayBuffer
//   傳送端：先送 JSON 字串表頭，再送多個 64 KB 區塊，最後送 '{"t":"end"}'
//   接收端：收齊後組成 Blob
export const FILE_META = { kind: 'file' };
const CHUNK = 64 * 1024, HIGH = 1024 * 1024;

export async function sendBlob(conn, blob, header, onProgress) {
  const dc = () => conn.dataChannel;
  conn.send(JSON.stringify({ t: 'file', size: blob.size, mime: blob.type, ...header }));
  const buf = await blob.arrayBuffer();
  for (let off = 0; off < buf.byteLength; off += CHUNK) {
    // 背壓：緩衝太多就等一下，避免把通道塞爆斷線
    while (dc() && dc().bufferedAmount > HIGH) {
      if (!conn.open) throw new Error('連線中斷');
      await new Promise((r) => setTimeout(r, 30));
    }
    if (!conn.open) throw new Error('連線中斷');
    conn.send(buf.slice(off, Math.min(off + CHUNK, buf.byteLength)));
    onProgress?.(Math.min(1, (off + CHUNK) / buf.byteLength));
  }
  conn.send(JSON.stringify({ t: 'end' }));
}

export function receiveBlobs(conn, { onStart, onProgress, onDone, onFail }) {
  let head = null, parts = [], got = 0;
  conn.on('data', (d) => {
    if (typeof d === 'string') {
      let m; try { m = JSON.parse(d); } catch { return; }
      if (m.t === 'file') { head = m; parts = []; got = 0; onStart?.(head); }
      else if (m.t === 'end' && head) {
        const blob = new Blob(parts, { type: head.mime || 'video/webm' });
        const h = head; head = null; parts = [];
        if (blob.size !== h.size) onFail?.(h, `檔案大小不符（${blob.size}/${h.size}）`);
        else onDone?.(h, blob);
      }
      return;
    }
    if (!head) return;
    const ab = d instanceof ArrayBuffer ? d : d?.buffer ? d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) : null;
    if (!ab) return;
    parts.push(ab); got += ab.byteLength;
    onProgress?.(head, got / head.size);
  });
  conn.on('close', () => { if (head) { onFail?.(head, '傳到一半連線中斷'); head = null; } });
}
