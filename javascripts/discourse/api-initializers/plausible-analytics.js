import { apiInitializer } from "discourse/lib/api";

export default apiInitializer((api) => {
  // Where events are sent: your Plausible instance. Without a scheme fetch()
  // would treat the host as a relative path, so default to https.
  let host = (settings.plausible_host || "").trim().replace(/\/+$/, "");
  if (host && !/^https?:\/\//i.test(host)) {
    host = `https://${host}`;
  }
  if (!host) {
    return;
  }

  // Which site the events are recorded under: the domain configured in
  // Plausible. Accepts a bare domain or a pasted URL; falls back to this
  // forum's hostname.
  const domain =
    (settings.plausible_domain || "")
      .trim()
      .replace(/^[a-z]+:\/\//i, "")
      .split("/")[0] || window.location.hostname;

  // Audience opt-outs: bail before wiring up any listeners at all.
  const currentUser = api.getCurrentUser();
  if (currentUser && !settings.track_logged_in_users) {
    return;
  }
  if (currentUser?.staff && settings.exclude_staff) {
    return;
  }

  const isLocalhost =
    window.location.protocol === "file:" ||
    /^localhost$|^127(\.\d+){1,3}$|^\[?::1\]?$/.test(window.location.hostname);
  if (isLocalhost && !settings.track_localhost && !settings.debug_mode) {
    return;
  }

  const site = api.container.lookup("service:site");
  const router = api.container.lookup("service:router");
  const appEvents = api.container.lookup("service:app-events");

  // Discourse serves one-time-token pages as regular Ember routes (see
  // app-route-map.js in core); those tokens must never leave the browser.
  const SENSITIVE_PATHS =
    /^\/(u\/(password-reset|activate-account|confirm-new-email|confirm-old-email)|session\/email-login|associate|invites)(\/|$)/;

  function currentUrl() {
    const { origin, pathname, search } = window.location;
    const match = pathname.match(SENSITIVE_PATHS);
    if (match) {
      return `${origin}/${match[1]}/redacted`;
    }
    return `${origin}${pathname}${search}`;
  }

  // The privacy contract: nothing that happens on a private-message page is
  // sent, no matter which feature produced the event — a PM's URL contains
  // its title-derived slug. Enforced centrally in track() below.
  function onPrivatePage() {
    const routeName = router?.currentRouteName || "";
    if (routeName.startsWith("userPrivateMessages")) {
      return true;
    }
    if (routeName === "topic" || routeName.startsWith("topic.")) {
      const topic = api.container.lookup("controller:topic")?.model;
      return topic?.archetype === "private_message";
    }
    return false;
  }

  // Talks straight to Plausible's Events API instead of loading script.js, so
  // there is no external script to allowlist in the CSP and nothing extra for
  // the browser to fetch. `text/plain` matches what the official script sends
  // and avoids a CORS preflight. https://plausible.io/docs/events-api
  function track(name, props) {
    if (onPrivatePage()) {
      if (settings.debug_mode) {
        // eslint-disable-next-line no-console
        console.log("[plausible] dropped (private-message page)", name);
      }
      return;
    }

    const payload = {
      name,
      url: currentUrl(),
      domain,
      referrer: document.referrer || null,
    };
    if (props && Object.keys(props).length > 0) {
      payload.props = props;
    }

    if (settings.debug_mode) {
      // eslint-disable-next-line no-console
      console.log("[plausible]", payload);
    }

    if (isLocalhost && !settings.track_localhost) {
      return; // debug_mode still logged it above
    }
    try {
      // The visitor opt-out flag the official script honors.
      if (window.localStorage.getItem("plausible_ignore") === "true") {
        return;
      }
    } catch {
      // localStorage can throw (private browsing); treat as not opted out.
    }

    fetch(`${host}/api/event`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify(payload),
      keepalive: true, // let the request survive a navigation away
    }).catch(() => {});
  }

  // Mirror the official script's global so other themes and plugins can send
  // their own events: window.plausible("Event Name", { props: { ... } })
  if (!window.plausible) {
    window.plausible = (name, options) => track(name, options?.props);
  }

  // Private messages (and whispers, for post creation) are never tracked.
  function isPrivate(post, composerModel) {
    return (
      post?.archetype === "private_message" ||
      post?.topic?.archetype === "private_message" ||
      composerModel?.privateMessage === true
    );
  }

  function isWhisper(post) {
    const whisper = site?.post_types?.whisper;
    return Boolean(whisper) && post?.post_type === whisper;
  }

  function categoryProps(post, composerModel) {
    if (!settings.include_category_prop) {
      return {};
    }
    const candidates = [
      composerModel?.category, // Category object on the composer model
      post?.topic?.category, // Category object on posts in a topic stream
      post?.category, // category id on freshly created posts
      post?.category_id,
      post?.topic?.category_id,
    ];
    for (const candidate of candidates) {
      if (!candidate) {
        continue;
      }
      const category =
        typeof candidate === "object"
          ? candidate
          : site?.categories?.find((c) => c.id === parseInt(candidate, 10));
      if (category?.name) {
        return { category: category.name };
      }
    }
    return {};
  }

  // ---- Pageviews ----------------------------------------------------------
  // `page:changed` fires on the initial load and again on every Ember route
  // transition, which is exactly the SPA coverage a plain <script> tag lacks.
  // Deduped by URL because some transitions re-fire for the same page.
  let lastPageviewUrl;
  let lastSearchTerm;
  api.onPageChange(() => {
    const url = window.location.href;
    if (settings.track_pageviews && url !== lastPageviewUrl) {
      lastPageviewUrl = url;
      track("pageview");
    }

    // Full-page search lives at /search?q=… — there's no dedicated appEvent,
    // but every executed search is a route transition to this route.
    if (settings.track_search) {
      if (router?.currentRouteName !== "full-page-search") {
        lastSearchTerm = null; // re-running a search after leaving counts again
      } else {
        const term = router.currentRoute?.queryParams?.q?.trim();
        if (term && term !== lastSearchTerm) {
          lastSearchTerm = term;
          track("Search", settings.include_search_term ? { term } : {});
        }
      }
    }
  });

  // ---- Content creation ---------------------------------------------------
  if (settings.track_topic_created) {
    appEvents.on("topic:created", (post, composerModel) => {
      if (!isPrivate(post, composerModel)) {
        track("Topic Created", categoryProps(post, composerModel));
      }
    });
  }

  if (settings.track_post_created) {
    appEvents.on("post:created", (post, maybeComposer) => {
      // Core passes only the created post here, and it carries no archetype
      // or topic yet. The event fires inside the composer model's save(), so
      // the composer service still holds that model — use it to detect PMs
      // and attribute the category.
      const composerModel =
        maybeComposer || api.container.lookup("service:composer")?.model;
      if (!isPrivate(post, composerModel) && !isWhisper(post)) {
        track("Post Created", categoryProps(post, composerModel));
      }
    });
  }

  // ---- Post interactions --------------------------------------------------
  if (settings.track_likes) {
    appEvents.on("page:like-toggled", (post, likeAction) => {
      // Only count the "like" direction; removing a like is undone intent.
      if (likeAction?.acted && !isPrivate(post)) {
        track("Post Liked", categoryProps(post));
      }
    });
  }

  if (settings.track_post_bookmarks || settings.track_topic_bookmarks) {
    // Fired with (saveData, { target, targetId }) on creation and
    // (null, { target, targetId }) on removal — see models/post.js,
    // lib/topic-bookmark-manager.js and controllers/topic.js in core.
    appEvents.on("bookmarks:changed", (data, opts) => {
      if (!data) {
        return; // removals pass null
      }
      const isTopic = opts?.target === "topic";
      if (
        isTopic ? !settings.track_topic_bookmarks : !settings.track_post_bookmarks
      ) {
        return;
      }
      // Bookmarks are created from a topic page, so the current topic tells
      // us whether this is a PM and which category to attribute it to.
      const topic = api.container.lookup("controller:topic")?.model;
      if (topic?.archetype === "private_message") {
        return;
      }
      const props =
        settings.include_category_prop && topic?.category?.name
          ? { category: topic.category.name }
          : {};
      track(isTopic ? "Topic Bookmarked" : "Post Bookmarked", props);
    });
  }

  // ---- Outbound links -----------------------------------------------------
  if (settings.track_outbound_links) {
    const onClick = (event) => {
      if (event.type === "auxclick" && event.button !== 1) {
        return; // middle-click navigates; right-click doesn't
      }
      const link =
        event.target instanceof Element && event.target.closest("a[href]");
      if (!link) {
        return;
      }
      let target;
      try {
        target = new URL(link.href, window.location.href);
      } catch {
        return;
      }
      if (
        !/^https?:$/.test(target.protocol) ||
        target.hostname === window.location.hostname
      ) {
        return;
      }
      track("Outbound Link: Click", { url: target.href });
    };
    // Capture phase, so Discourse's own link click handling can't swallow it.
    const options = { capture: true, passive: true };
    document.addEventListener("click", onClick, options);
    document.addEventListener("auxclick", onClick, options);
  }

  // ---- Anything else ------------------------------------------------------
  // Any appEvent listed in the forward_app_events setting is forwarded as a
  // Plausible event of the same name, e.g. `composer:opened`.
  (settings.forward_app_events || "")
    .split("|")
    .map((name) => name.trim())
    .filter(Boolean)
    .forEach((name) => {
      appEvents.on(name, () => track(name));
    });
});
