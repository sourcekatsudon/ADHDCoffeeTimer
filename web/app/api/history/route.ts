import { NextRequest, NextResponse } from 'next/server';
import { currentAccount } from '../../../auth';
import { loadAccountDevices } from '../../../lib/activity-summary';
import { mergeHistories, responseHeaders, storeReady, userKey } from '../../../lib/store';

export const runtime = 'nodejs';
export async function GET(req: NextRequest) {
  const account = await currentAccount();
  if (!account) return NextResponse.json({ error: 'Sign in first.' }, { status: 401, headers: responseHeaders });
  if (!storeReady()) return NextResponse.json({ error: 'Supabase database is not connected yet.' }, { status: 503, headers: responseHeaders });
  const raw = req.nextUrl.searchParams.get('days');
  if (raw !== null && !['7', '30', '90', '180'].includes(raw)) {
    return NextResponse.json({ error: 'Invalid history range.' }, { status: 400, headers: responseHeaders });
  }
  try {
    const devices = await loadAccountDevices(userKey(account.id));
    // Allow calendar/timezone boundaries (including DST). The browser selects
    // the exact local calendar days; old callers keep their rolling 32-day view.
    const now = Date.now() / 1000;
    const oldest = now - (raw === null ? 32 : Number(raw) + 2) * 86400;
    const history = mergeHistories(devices, oldest, now);
    return NextResponse.json({
      history,
      totalSeconds: history.reduce((a, v) => a + v.seconds, 0),
      devices: devices.map(d => ({ id: d.deviceId, name: d.deviceName, updatedAt: d.updatedAt })),
      mergeNote: 'Activity from separate PCs is summed and capped at 15 minutes per time cell.',
    }, { headers: responseHeaders });
  } catch {
    return NextResponse.json({ error: 'Could not load your private activity.' }, { status: 503, headers: responseHeaders });
  }
}
