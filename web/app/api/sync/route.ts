import { NextRequest, NextResponse } from 'next/server';
import {
  deviceHeaders,
  devicePath,
  parseSyncPayload,
  readDocument,
  saveDeviceSnapshot,
  storeReady,
  tokenPath,
  type DeviceToken,
} from '../../../lib/store';

export const runtime = 'nodejs';
export function OPTIONS() { return new NextResponse(null, { status: 204, headers: deviceHeaders }); }
export async function POST(req: NextRequest) {
  if (!storeReady()) return NextResponse.json({ error: 'Supabase storage not connected.' }, { status: 503, headers: deviceHeaders });
  const bearer = req.headers.get('authorization')?.match(/^Bearer ([a-f0-9]{64})$/i)?.[1];
  if (!bearer) return NextResponse.json({ error: 'Device authorization required.' }, { status: 401, headers: deviceHeaders });
  try {
    const key = await readDocument<DeviceToken>(tokenPath(bearer));
    if (!key || key.expiresAt < Date.now()) {
      return NextResponse.json({ error: 'Device token expired. Pair this PC again.' }, { status: 401, headers: deviceHeaders });
    }
    const data = await req.json().catch(() => null);
    const now = Math.floor(Date.now() / 1000);
    const parsed = parseSyncPayload(data, now);
    if (!parsed.ok) {
      return NextResponse.json({ error: parsed.error }, { status: 400, headers: deviceHeaders });
    }
    // Each PC writes only within its own authenticated user/device document.
    // Merges are strictly additive (union of valid slots, max seconds per slot):
    // missing slots, empty arrays, local clears, or lower values never erase or
    // shrink previously recorded cloud history.
    const path = devicePath(key.userKey, key.deviceId);
    const updatedAt = await saveDeviceSnapshot(path, key.deviceId, parsed.deviceName, parsed.cells, now);
    return NextResponse.json(
      { ok: true, updatedAt, mergeMode: 'union-max', supportsHistoryChunks: true },
      { headers: deviceHeaders },
    );
  } catch {
    return NextResponse.json({ error: 'Sync failed. The next attempt will retry.' }, { status: 503, headers: deviceHeaders });
  }
}
