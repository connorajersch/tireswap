import { useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import { trackEvent } from "../lib/analytics";
import { sponsorFor, spotLabel } from "../lib/sponsors";

/** A view counts once at least half of the spot has been on screen this long. */
const VIEW_MILLISECONDS = 1000;

type SponsorSpotProps = {
  /** "Windsor, ON", always from locations.json and never from the URL. */
  city: string;
};

/** The city's sponsor, or an invitation to become it. Both count views and clicks. */
const SponsorSpot = ({ city }: SponsorSpotProps) => {
  const ref = useRef<HTMLParagraphElement>(null);
  const sponsor = sponsorFor(city, new Date());
  const spot = spotLabel(city, sponsor);

  useEffect(() => {
    const element = ref.current;
    if (!element || !("IntersectionObserver" in window)) {
      return undefined;
    }
    let timer: number | undefined;
    const observer = new IntersectionObserver(
      ([entry]) => {
        window.clearTimeout(timer);
        if (entry?.isIntersecting) {
          timer = window.setTimeout(() => {
            observer.disconnect();
            trackEvent("sponsor_view", { spot });
          }, VIEW_MILLISECONDS);
        }
      },
      { threshold: 0.5 },
    );
    observer.observe(element);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [spot]);

  const onClick = () => trackEvent("sponsor_click", { spot });

  return (
    <p className="sponsor" ref={ref}>
      {sponsor ? (
        // Without "noreferrer", so sponsors can see TireSwap in their own analytics.
        // eslint-disable-next-line react/jsx-no-target-blank
        <a href={sponsor.url} target="_blank" rel="sponsored noopener" onClick={onClick}>
          <span>Sponsored</span> <strong>{sponsor.name}</strong> {sponsor.offer}
        </a>
      ) : (
        <Link to="/business/" onClick={onClick}>
          Own a tire shop? Sponsor {city.replace(/, [A-Z]{2}$/, "")}
        </Link>
      )}
    </p>
  );
};

export default SponsorSpot;
