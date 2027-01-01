/** Message key shown on My trip when push notifications lack a configured server. */
export const PUSH_SERVER_UNAVAILABLE_NOTICE = 'myRouteNotificationsNeedServer' as const;

export type PushServerNotice = typeof PUSH_SERVER_UNAVAILABLE_NOTICE | null;

/** Push while the app is closed needs a configured server; local reminders do not. */
export function pushServerNotice(hasConfiguredServer: boolean): PushServerNotice {
  return hasConfiguredServer ? null : PUSH_SERVER_UNAVAILABLE_NOTICE;
}
