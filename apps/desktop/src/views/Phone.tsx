import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type PairedDeviceRow } from '../api.ts';
import { Card, Pill, Empty } from '../ui.tsx';

/**
 * The phone, from the desk's side.
 *
 * Everything that only makes sense in a pocket lives on the phone — the alarm that has to ring
 * while the machine is asleep, the journey read while walking, the trip logged at the stop. This
 * panel is the other end of that: it hands out a pairing code, lists what is paired, and takes a
 * phone away again.
 *
 * The code is shown large and plainly, because it is going to be read off this screen and typed
 * on a small one. It is good for ten minutes, works once, and is not recoverable afterwards —
 * so it is shown until it is used or the student closes it, and never stored anywhere it could be
 * read back.
 */
export function Phone({ notify }: { notify: (text: string, danger?: boolean) => void }) {
  const [devices, setDevices] = useState<PairedDeviceRow[]>([]);
  const [trips, setTrips] = useState(0);
  const [offer, setOffer] = useState<{ code: string; expiresAt: string } | null>(null);
  // What the phone types: this machine's address on the home network, as the core reports it —
  // never this page's own origin, which is 127.0.0.1 and means "this computer" to whoever opens it.
  const [address, setAddress] = useState<string>('');
  const [addresses, setAddresses] = useState<string[]>([]);
  const [open, setOpen] = useState(true);

  const fail = useCallback(
    (e: unknown) => notify(e instanceof ApiError ? e.message : String(e), true),
    [notify],
  );

  const load = useCallback(async () => {
    try {
      const listed = await api.devices();
      setDevices(listed.devices);
      setTrips(listed.tripsFromPhone);
      setAddresses(listed.addresses);
      setOpen(listed.open);
      setAddress((current) => (current && listed.addresses.includes(current) ? current : (listed.addresses[0] ?? '')));
    } catch (e) {
      fail(e);
    }
  }, [fail]);

  useEffect(() => {
    void load();
  }, [load]);

  // A code that has expired is worse than no code: the student types it, it fails, and they have
  // no way to tell whether the pairing is broken or the code simply timed out.
  useEffect(() => {
    if (!offer) return;
    const left = Date.parse(offer.expiresAt) - Date.now();
    if (left <= 0) {
      setOffer(null);
      return;
    }
    const timer = setTimeout(() => setOffer(null), left);
    return () => clearTimeout(timer);
  }, [offer]);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Phone</h1>
          <div className="page-sub">
            Alarms, the journey, and the trips you log — the parts that belong in a pocket.
          </div>
        </div>
      </div>

      <div className="grid cols-2">
        <div className="grid">
          <Card title="Pair a phone">
            {offer ? (
              <>
                <div className="small muted">On the phone, Desk tab — address:</div>
                <div className="pair-code mono" style={{ fontSize: '1.2rem' }}>{address || 'no network address'}</div>
                <div className="small muted">code:</div>
                <div className="pair-code">{offer.code}</div>
                <p className="small muted">
                  The phone must be on the same Wi-Fi as this computer. The code works once, and expires at{' '}
                  {new Date(offer.expiresAt).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                  .
                </p>
                <button
                  className="btn"
                  onClick={() =>
                    void api
                      .cancelPairCode()
                      .then(() => setOffer(null))
                      .catch(fail)
                  }
                >
                  Cancel
                </button>
              </>
            ) : (
              <>
                {!open ? (
                  <p className="small" style={{ marginTop: 0, color: 'var(--warn)' }}>
                    ATLAS is listening on this computer only, so no phone can reach it. Set{' '}
                    <code className="mono">ATLAS_BIND=0.0.0.0</code> in <code className="mono">.env</code> and restart.
                  </p>
                ) : addresses.length === 0 ? (
                  <p className="small" style={{ marginTop: 0, color: 'var(--warn)' }}>
                    This computer is not on a network right now. Connect it to the same Wi-Fi as the phone.
                  </p>
                ) : (
                  <>
                    <p className="small muted" style={{ marginTop: 0 }}>
                      In the ATLAS app on the phone (Desk tab), the desk address is:
                    </p>
                    <div className="pair-code mono" style={{ fontSize: '1.2rem' }}>{address}</div>
                    {addresses.length > 1 && (
                      <label className="field small">
                        <span className="muted">This computer has more than one address — pick the one on the phone's Wi-Fi</span>
                        <select value={address} onChange={(e) => setAddress(e.target.value)}>
                          {addresses.map((a) => (
                            <option key={a} value={a}>{a}</option>
                          ))}
                        </select>
                      </label>
                    )}
                    <p className="small muted">
                      The phone must be on the same Wi-Fi. Then ask for a code here and type both into the phone.
                    </p>
                  </>
                )}
                <button
                  className="btn primary"
                  onClick={() => void api.pairCode().then(setOffer).catch(fail)}
                >
                  Show a pairing code
                </button>
              </>
            )}
          </Card>

          <PhoneSwitch fail={fail} />

          <Card title="What a paired phone can do">
            <ul className="plain small">
              <li>Fetch the day: alarms, the journey, the plan, and the notes to read.</li>
              <li>Send back the trips you log, including which stop you actually changed at.</li>
            </ul>
            <p className="small muted">
              And nothing else. A phone cannot export the database, read the question bank, or
              change a setting — so a phone left on a bus takes one day&rsquo;s plan with it.
            </p>
          </Card>
        </div>

        <Card title="Paired phones">
          {devices.length === 0 ? (
            <Empty>No phone yet.</Empty>
          ) : (
            <div className="list">
              {devices.map((device) => (
                <div key={device.id} className="list-row">
                  <div style={{ minWidth: 0 }}>
                    <strong>{device.name}</strong>
                    <div className="small muted">
                      {device.lastSeenAt
                        ? `last heard from ${new Date(device.lastSeenAt).toLocaleString()}`
                        : 'never used'}
                    </div>
                  </div>
                  <div className="spacer" />
                  <button
                    className="btn small danger"
                    onClick={() =>
                      void api
                        .revokeDevice(device.id)
                        .then(() => {
                          notify(`${device.name} can no longer connect.`);
                          return load();
                        })
                        .catch(fail)
                    }
                  >
                    Revoke
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="row small" style={{ marginTop: 12 }}>
            <Pill tone={trips > 0 ? 'ok' : undefined}>
              {trips} trip{trips === 1 ? '' : 's'} logged from a phone
            </Pill>
          </div>
        </Card>
      </div>
    </>
  );
}

/**
 * The phone switch. Off: this computer answers nobody on the network — not a phone, not a pairing
 * attempt. Worth turning off on a network that is not home (a café, the library, campus Wi-Fi).
 */
function PhoneSwitch({ fail }: { fail: (e: unknown) => void }) {
  const [state, setState] = useState<{ allowed: boolean; source: string } | null>(null);
  useEffect(() => {
    void api.phoneAccess().then(setState).catch(fail);
  }, [fail]);
  if (!state) return null;
  return (
    <Card title="Phone over Wi-Fi">
      <label className="row" style={{ gap: 10, alignItems: 'center' }}>
        <input
          type="checkbox"
          checked={state.allowed}
          disabled={state.source === 'environment'}
          onChange={(e) => void api.setPhoneAccess(e.target.checked).then(setState).catch(fail)}
        />
        <span>{state.allowed ? 'On — a paired phone can reach this computer' : 'Off — nothing on the network can reach this computer'}</span>
      </label>
      <p className="small muted" style={{ marginBottom: 0 }}>
        Turn it off on a network that is not your home (a café, the library, campus Wi-Fi); the phone keeps
        what it has and catches up when you turn it on at home. {state.source === 'environment' ? 'Set by ATLAS_ALLOW_LAN.' : ''}
      </p>
    </Card>
  );
}
