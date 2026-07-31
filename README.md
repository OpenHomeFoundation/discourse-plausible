# Plausible Analytics

A Discourse **theme component** that sends pageviews **and rich custom events**
to [Plausible Analytics](https://plausible.io) — Cloud or self-hosted. Beyond
basic page views it tracks topic creation, replies, likes, bookmarks, searches,
outbound link clicks, and (optionally) **any Discourse appEvent you name**.

It exists because a plain `<script>` tag in a theme's `</head>` only sees the
first page load: Discourse is an Ember single-page app, so all subsequent
navigation and user activity is invisible to it. This component hooks
Discourse's client-side events instead.

## Compatibility

Event hooks (`topic:created`, `post:created`, `page:like-toggled`,
`bookmarks:changed`) verified against Discourse core `main` as of July 2026.
All handlers are defensively guarded, so a missing or reshaped event degrades
to "that event isn't tracked" rather than a broken site.

## How it works

- **No external script.** The component talks directly to Plausible's
  [Events API][events-api] (`POST /api/event`) using the same wire format as
  the official `script.js`. That means **no CSP changes**, nothing to
  allowlist, no third-party script to load, and it works with Discourse's
  strict CSP out of the box.
- **Pageviews** are sent on `page:changed`, which fires on the initial load and
  on every in-app route transition (deduplicated by URL).
- **Custom events** are subscribed via Discourse `appEvents`
  (`topic:created`, `post:created`, `page:like-toggled`,
  `bookmarks:changed`), searches are detected from the
  `/search?q=…` route, and outbound clicks from a capture-phase click listener.
- **Privacy defaults:** no cookies, no user identifiers, private messages and
  whispers are never tracked, search terms are excluded unless you opt in, and
  the `plausible_ignore` localStorage flag from the official script is honored.

Trade-off of not loading the official script: Plausible's newer
engagement/scroll-depth signals aren't sent, so time-on-page style metrics
won't populate. Visitor/visit counting works normally (it's done server-side
by Plausible from IP + User-Agent).

[events-api]: https://plausible.io/docs/events-api

## Events sent

| Plausible event        | Fires when                                       | Props           | Toggled by              |
| ---------------------- | ------------------------------------------------ | --------------- | ----------------------- |
| `pageview`             | Initial load and every in-app navigation         | —               | `track_pageviews`       |
| `Topic Created`        | A user creates a new topic (PMs excluded)        | `category`      | `track_topic_created`   |
| `Post Created`         | A user posts a reply (PMs and whispers excluded) | `category`      | `track_post_created`    |
| `Post Liked`           | A user likes a post (unliking is not tracked)    | `category`      | `track_likes`           |
| `Post Bookmarked`      | A user bookmarks a post                          | `category`      | `track_post_bookmarks`  |
| `Topic Bookmarked`     | A user bookmarks a whole topic                   | `category`      | `track_topic_bookmarks` |
| `Search`               | A full-page search (`/search?q=…`) is executed   | `term` (opt-in) | `track_search`          |
| `Outbound Link: Click` | A visitor clicks a link to another site          | `url`           | `track_outbound_links`  |
| *(your own)*           | Any appEvent listed in `forward_app_events`      | —               | `forward_app_events`    |

Every event has its own on/off setting in the component's admin UI.

## Setup in Plausible

1. Add your forum as a site in Plausible and note the domain you used.
2. Custom events only show up once you add them as **goals**:
   **Site settings → Goals → Add goal → Custom event**, using the exact names
   from the table above.
3. To break goals down by `category`, `term`, or `url`, enable those keys under
   **Site settings → Custom properties**.

Login and sign-up funnels need no custom events — modern Discourse serves them
as full pages, so `/login` and `/signup` can be tracked as pageview goals.

## Install

1. **Admin → Customize → Themes → Components → Install → From a git repository**
   and paste this repo's URL (or **From your device** with a zip).
2. Add the component to your active theme.
3. In the component settings, set `plausible_domain` to the domain configured
   in Plausible (or leave blank to use the forum's hostname). Self-hosters:
   point `plausible_host` at your instance.
4. Hard-refresh the forum and watch the events arrive in your Plausible
   dashboard. Enable `debug_mode` to see every payload in the browser console.

## Settings

| Setting                  | Default                | What it does                                            |
| ------------------------ | ---------------------- | ------------------------------------------------------- |
| `plausible_host`         | `https://plausible.io` | Where events are sent — your Plausible instance         |
| `plausible_domain`       | *(forum hostname)*     | Which Plausible site records the events (`data-domain`) |
| `track_pageviews`        | on                     | SPA pageviews                                           |
| `track_topic_created`    | on                     | `Topic Created` events                                  |
| `track_post_created`     | on                     | `Post Created` events                                   |
| `track_likes`            | on                     | `Post Liked` events                                     |
| `track_post_bookmarks`   | on                     | `Post Bookmarked` events                                |
| `track_topic_bookmarks`  | on                     | `Topic Bookmarked` events                               |
| `track_search`           | on                     | `Search` events                                         |
| `include_search_term`    | off                    | Attach the query as a `term` prop (may contain PII)     |
| `track_outbound_links`   | on                     | `Outbound Link: Click` events                           |
| `include_category_prop`  | on                     | Attach the category name to content events              |
| `track_logged_in_users`  | on                     | Turn off to track only anonymous visitors               |
| `exclude_staff`          | off                    | Never track admins/moderators                           |
| `forward_app_events`     | *(empty)*              | Extra appEvents to forward verbatim                     |
| `track_localhost`        | off                    | Also send events from localhost                         |
| `debug_mode`             | off                    | Log every payload to the browser console                |

## Translations

The component description and every setting description shown in the admin UI
are localized via `locales/*.yml` (Discourse reads them from
`theme_metadata`, matching the admin user's locale and falling back to
English). English, German, Spanish, French, and Dutch are included. Add a
language by dropping a `locales/<code>.yml` alongside `en.yml` with the same
keys. Note that setting *names* (e.g. `track_pageviews`) and the Plausible
event names themselves are not translatable — only the descriptions are.

## Tracking more events

Two escape hatches, no code changes required for the first:

- **`forward_app_events`** — list any Discourse appEvent names
  (e.g. `composer:opened`) and each is forwarded as a Plausible event of the
  same name. Discover event names by grepping Discourse core for
  `appEvents.trigger`.
- **`window.plausible("Event Name", { props: { … } })`** — the component
  exposes the same global the official script does, so other theme components
  and plugins can send their own events through it.

## Privacy notes

- Nothing is stored on the visitor's device; no cookies or fingerprinting.
- Private messages and whispers are never tracked, regardless of settings.
  This is enforced centrally: on a private-message page (the PM itself or the
  messages inbox) **no event of any kind is sent** — not pageviews, not
  outbound clicks, not forwarded appEvents, not `window.plausible()` calls —
  because a PM's URL contains its title-derived slug.
- URLs of one-time-token pages (password reset, email login, account
  activation, email confirmation, invite redemption, account association) are
  redacted to `…/redacted` before sending, so tokens never leave the browser.
- `include_category_prop` will include the names of **restricted** categories
  when their members trigger events — turn it off if your category names are
  themselves sensitive.
- Visitors can opt out by setting `localStorage.plausible_ignore = "true"`,
  same as with the official script.

## Structure

```
about.json
settings.yml
locales/en.yml
javascripts/discourse/api-initializers/plausible-analytics.js
```

## License

[Apache License 2.0](LICENSE)
