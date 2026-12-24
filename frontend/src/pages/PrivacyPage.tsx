export function PrivacyPage() {
  return (
    <article className="mx-auto max-w-2xl space-y-5 px-6 py-14 leading-7">
      <h1 className="text-4xl font-bold tracking-[-.045em]">Privacy policy</h1>
      <p>
        Land GIS uses Cloudflare Turnstile to distinguish people from automated traffic.
        Turnstile runs in the background and processes signals from your browser and device.
        See the{' '}
        <a className="underline" href="https://www.cloudflare.com/turnstile-privacy-policy/">
          Cloudflare Turnstile Privacy Addendum
        </a>{' '}
        for details.
      </p>
      <p>
        Requests pass through the chillguys.studio domain operator and Cloudflare.
        We use your IP address and browser identification to protect API sessions
        and limit automated requests. After verification, a secure session cookie
        lasts 15 minutes. Your browser also remembers when verification expires.
      </p>
      <p>
        Your saved listings are stored in this browser. Clearing site data removes
        them and ends your session.
      </p>
    </article>
  );
}
