import { NextResponse } from 'next/server';
import { currentAccount } from '../../../../auth';
import { loadAccountDevices } from '../../../../lib/activity-summary';
import { historyCsvRows } from '../../../../lib/history-csv';
import { responseHeaders, storeReady, userKey } from '../../../../lib/store';

export const runtime = 'nodejs';
export async function GET() {
  const account = await currentAccount();
  if (!account) return NextResponse.json({ error: 'ログインしてください。' }, { status: 401, headers: responseHeaders });
  if (!storeReady()) return NextResponse.json({ error: '保存領域が未接続です。' }, { status: 503, headers: responseHeaders });
  try {
    const devices = await loadAccountDevices(userKey(account.id));
    const rows = historyCsvRows(devices);
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        // Batch small rows to reduce streaming overhead.
        let chunk = '';
        while (chunk.length < 32768) {
          const next = rows.next();
          if (next.done) {
            if (chunk) controller.enqueue(encoder.encode(chunk));
            controller.close(); return;
          }
          chunk += next.value;
        }
        controller.enqueue(encoder.encode(chunk));
      },
      cancel() { rows.return(undefined); },
    });
    return new Response(stream, { headers: {
      ...responseHeaders, 'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="focus-history-all.csv"',
    } });
  } catch {
    return NextResponse.json({ error: '全履歴を取得できませんでした。もう一度お試しください。' }, { status: 503, headers: responseHeaders });
  }
}
