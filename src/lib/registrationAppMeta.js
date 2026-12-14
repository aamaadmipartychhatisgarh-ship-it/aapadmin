// Identity of the Worker Registration app (public pages /join and /r/<token>): ONE place for the app name, used by the page
// metadata (title, application name, Apple home-screen title) and the PWA manifest, so they can never disagree.
export const REGISTRATION_APP_NAME = "AAP";

export const registrationAppMetadata = {
  title: `${REGISTRATION_APP_NAME} — Worker Registration`,
  applicationName: REGISTRATION_APP_NAME,
  description: "Aam Aadmi Party Chhattisgarh — Worker Registration",
  manifest: "/registration-app.webmanifest",
  appleWebApp: { capable: true, title: REGISTRATION_APP_NAME, statusBarStyle: "default" },
  robots: { index: false, follow: false },
};
