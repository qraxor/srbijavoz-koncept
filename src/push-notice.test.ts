import { PUSH_SERVER_UNAVAILABLE_NOTICE, pushServerNotice } from './push-notice';

describe('push server notice', () => {
  it('shows a notice on My trip when no server is configured', () => {
    expect(pushServerNotice(false)).toBe(PUSH_SERVER_UNAVAILABLE_NOTICE);
  });

  it('hides the notice when a server is configured', () => {
    expect(pushServerNotice(true)).toBeNull();
  });
});
