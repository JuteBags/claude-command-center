// The Public switch's busy state, kept honest: 'on' only while a "Make public" request is in flight (not while the
// sheet merely sits open), 'off' while a revoke runs. Every outcome clears it, so the switch is usable again
// without a reload (#99 live bug: after "Make public" the switch stayed disabled, because only Cancel cleared it).
export type SharePending = '' | 'on' | 'off';
export type ShareSwitchEvent = 'submit' | 'made' | 'failed' | 'cancel' | 'revoke' | 'revoked';

export function shareSwitch(_s: SharePending, e: ShareSwitchEvent): SharePending {
  switch (e) {
    case 'submit': return 'on';
    case 'revoke': return 'off';
    case 'made': case 'failed': case 'cancel': case 'revoked': return '';
  }
}
