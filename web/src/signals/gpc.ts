/** Global Privacy Control. Undefined when the browser doesn't have the setting. */
export const readGpc = (nav: { globalPrivacyControl?: boolean }): boolean | undefined =>
  typeof nav.globalPrivacyControl === 'boolean' ? nav.globalPrivacyControl : undefined;
