import {
  type FormEvent,
  type KeyboardEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { ApiError, type SearchLocation, dataMode, searchLocations } from "../api/client";
import { errorMessage } from "../api/errors";
import { popularLocationsStatic } from "../api/staticClient";
import { shortCityName } from "../lib/cityPages";
import { canNarrowPostal } from "../lib/postal";

const MAX_OPTIONS = 6;

/**
 * Static builds search an in-memory index, so they can suggest on every keystroke.
 * Against the API each lookup is a server round trip, so that mode waits for submit.
 */
const liveSuggestions = dataMode === "static";

type Status = "idle" | "loading" | "ready" | "none" | "error";

type SearchBoxProps = {
  variant: "hero" | "header";
  onPick: (location: SearchLocation) => void;
};

const optionName = (location: SearchLocation): string =>
  [location.postal_code, shortCityName(location.city ?? "")].filter(Boolean).join(", ") ||
  `${location.lat.toFixed(4)}, ${location.lon.toFixed(4)}`;

const SearchBox = ({ variant, onPick }: SearchBoxProps) => {
  const id = useId();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<SearchLocation[]>([]);
  const [active, setActive] = useState(0);
  const [status, setStatus] = useState<Status>("idle");
  const [message, setMessage] = useState("");
  const request = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const lookUp = async (text: string): Promise<SearchLocation[]> => {
    const ticket = ++request.current;
    const isCurrent = () => ticket === request.current;
    setStatus("loading");
    setActive(0);
    try {
      const found = text.trim()
        ? (await searchLocations(text)).results
        : await popularLocationsStatic(MAX_OPTIONS);
      const next = found.slice(0, MAX_OPTIONS);
      if (isCurrent()) {
        setOptions(next);
        setStatus(next.length > 0 ? "ready" : "none");
      }
      return next;
    } catch (error) {
      if (isCurrent()) {
        const noMatch =
          error instanceof ApiError && (error.status === 404 || error.status === 400);
        setOptions([]);
        setStatus(noMatch ? "none" : "error");
        setMessage(errorMessage(error, "Something went wrong while searching."));
      }
      return [];
    }
  };

  // The prerendered homepage shows this box before the app starts. Keep what was typed.
  useEffect(() => {
    const input = inputRef.current;
    if (input?.value) {
      setQuery(input.value);
      if (liveSuggestions) {
        setOpen(document.activeElement === input);
        void lookUp(input.value);
      }
    }
    // Only on start: after that, onChange has it.
  }, []);

  // Drop answers that arrive after the box is gone.
  useEffect(
    () => () => {
      request.current += 1;
    },
    [],
  );

  const pick = (location: SearchLocation) => {
    request.current += 1;
    setQuery("");
    setOpen(false);
    setOptions([]);
    setStatus("idle");
    onPick(location);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setOpen(true);
    const chosen = options[active];
    if (status === "ready" && chosen && query.trim()) {
      pick(chosen);
      return;
    }
    if (!query.trim()) {
      return;
    }
    const found = await lookUp(query);
    const [only] = found;
    if (only && (liveSuggestions || found.length === 1)) {
      pick(only);
    }
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      setOpen(false);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      if (options.length > 0) {
        const step = event.key === "ArrowDown" ? 1 : -1;
        setActive((active + step + options.length) % options.length);
      }
    }
  };

  const showList = open && status === "ready";

  return (
    <form
      className={`search search-${variant}`}
      role="search"
      onSubmit={(event) => void handleSubmit(event)}
    >
      <label className="sr-only" htmlFor={`${id}-input`}>
        City or postal code
      </label>
      <input
        ref={inputRef}
        id={`${id}-input`}
        type="text"
        role="combobox"
        autoComplete="off"
        aria-autocomplete="list"
        aria-expanded={showList}
        aria-controls={`${id}-list`}
        aria-activedescendant={showList ? `${id}-option-${active}` : undefined}
        placeholder={variant === "hero" ? "City or postal code" : "Find a city"}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setOpen(true);
          if (liveSuggestions) {
            void lookUp(event.target.value);
          } else {
            setStatus("idle");
          }
        }}
        onFocus={() => {
          setOpen(true);
          if (liveSuggestions && status === "idle") {
            void lookUp(query);
          }
        }}
        onBlur={() => setOpen(false)}
        onKeyDown={handleKeyDown}
      />
      {variant === "hero" && <button type="submit">Get dates</button>}

      {open && status !== "idle" && (
        // Keep focus in the input while the list is clicked.
        <div className="search-menu" onMouseDown={(event) => event.preventDefault()}>
          {status === "ready" && (
            <ul id={`${id}-list`} role="listbox" aria-label="Matching places">
              {options.map((location, index) => (
                <li
                  key={location.data_id ?? `${location.lat}:${location.lon}:${index}`}
                  id={`${id}-option-${index}`}
                  role="option"
                  aria-selected={index === active}
                  onMouseEnter={() => setActive(index)}
                  onClick={() => pick(location)}
                >
                  <span>{optionName(location)}</span>
                  <span>{location.province}</span>
                </li>
              ))}
            </ul>
          )}
          {status === "ready" && options.length > 1 && canNarrowPostal(query) && (
            <p>Type your full postal code to narrow this down.</p>
          )}
          {status === "loading" && !liveSuggestions && <p role="status">Searching...</p>}
          {status === "none" && (
            <p role="status">No match. Try a nearby city or a full postal code.</p>
          )}
          {status === "error" && (
            <p role="alert">
              {message}{" "}
              <button type="button" onClick={() => void lookUp(query)}>
                Try again
              </button>
            </p>
          )}
        </div>
      )}
    </form>
  );
};

export default SearchBox;
