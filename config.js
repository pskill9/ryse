/* =============================================================
   [RYsE] Rise of Dominion (Server 2254) — Alliance Config
   ============================================================= */

window.ALLIANCE_CONFIG = {
  tag: "RYsE",
  name: "RYsE",
  fullName: "Rise of Dominion",
  server: "2254",
  game: "Last War: Survival",

  // Deployed Google Apps Script Web App on anubisconsultants@gmail.com
  // Bound to spreadsheet 17wsaqQ9XOtc0tjGPsNRmKwSsSvZnp-EvEjkJ1wFUmgU
  apiUrl: "https://script.google.com/macros/s/AKfycbzEJdDlRVi20R3T9WgKVfWbiEIXq7PIYDE9qFkoKF5GiPaZtGKMwzr6hAdIIM2DUzsi6g/exec",

  spreadsheetUrl: "https://docs.google.com/spreadsheets/d/17wsaqQ9XOtc0tjGPsNRmKwSsSvZnp-EvEjkJ1wFUmgU/edit?gid=0#gid=0",
  icon: "assets/crest.png",
  // Deterministic illustrated character avatars per commander username (DiceBear v9 style:
  // adventurer, bottts, avataaars, lorelei, pixel-art, etc.)
  avatarStyle: "adventurer",

  theme: {
    accentA: "#e6b33d",   // RYsE molten gold
    accentB: "#3b82f6",   // RYsE royal storm blue
    accentC: "#5cc8ff",   // lightning cyan
  },

  // Weekly alliance targets (overridden dynamically by Alliance sheet values when present)
  targets: {
    vsWeeklyMin: 43000000,
    donationWeeklyMin: 30000,
  },

  alertCooldownSeconds: 10,

  alerts: [
    {
      key: "treasure",
      icon: "💰",
      minutes: 10,
      label: "Treasure",
      note: "Alliance treasure has been dug — claim it before it closes.",
      pushTitle: "💰 [RYsE] Treasure Found!",
      pushBody: "Dug now — 10 minutes to claim.",
      buttonLabel: "Treasure found",
      confirmLabel: "Yes — alert everyone",
    },
    {
      key: "gift",
      icon: "🎁",
      minutes: 10,
      label: "Lucky Gift",
      note: "A lucky gift is open — grab it before it expires.",
      pushTitle: "🎁 [RYsE] Lucky Gift Opened!",
      pushBody: "Open now — 10 minutes left.",
      buttonLabel: "Lucky gift opened",
      confirmLabel: "Yes — alert everyone",
    },
    {
      key: "rally",
      icon: "⚔️",
      minutes: 15,
      label: "Rally / Gathering",
      note: "Alliance rally / gathering point active — move and join now.",
      pushTitle: "⚔️ [RYsE] Rally Call!",
      pushBody: "Check alliance chat & join the rally now.",
      buttonLabel: "Rally call",
      confirmLabel: "Yes — alert everyone",
    },
    {
      key: "event",
      icon: "🌪️",
      minutes: 20,
      label: "Event Starting",
      note: "Marshall's Guard / Desert Storm / Zombie Siege starting soon!",
      pushTitle: "🌪️ [RYsE] Event Starting!",
      pushBody: "Get online and ready for the alliance event.",
      buttonLabel: "Event starting",
      confirmLabel: "Yes — alert everyone",
    },
  ],

  projection: {
    enabled: true,
    windowDays: 30,
    horizons: [7, 30],
    maxHorizon: 180,
    minPoints: 4,
    minCompleteness: 0.6,
    confidence: 0.80,
  },

  quickAnnounce: {
    enabled: true,
    hours: 6,
    maxLength: 300,
    buttonLabel: "Announce",
    placeholder: "Say something to the whole alliance…",
    note: "Posted publicly on the HQ board and pushed to subscribed members.",
  },

  push: {
    enabled: true,
    publicKey: "BJEHg35TgIbjrzxWtqcpVl_E9PEiOKEcO1f5rWsoFvb_OiZML2taApItyRMAikrjaPH_XX2GMHNx355mrQfYv0I",
  },

  callouts: {
    sheet: "Shoutouts",
    templates: [
      { type: "announcement", label: "Event announcement", text: "Alliance Event — \nWhen: \nWhat to do: " },
      { type: "announcement", label: "VS / Donation Reminder", text: "Reminder — \nTarget: \nDeadline: " },
      { type: "announcement", label: "Train Schedule", text: "Daily Train — \nConductor: \nVIP: \nDeparture: 20:00 Server Time" },
      { type: "shoutout", label: "MVP / Great Performance", text: "Outstanding performance this week — " },
      { type: "shoutout", label: "Thanks for Stepping In", text: "Huge thanks for helping the alliance — " },
    ],
    badges: [
      { key: "mvp", icon: "🏆", label: "MVP" },
      { key: "vs", icon: "⚡", label: "VS Beast" },
      { key: "treasure", icon: "💰", label: "Treasure" },
      { key: "helper", icon: "🤝", label: "Helper" },
      { key: "healer", icon: "💚", label: "Healer" },
      { key: "defender", icon: "🛡️", label: "Defender" },
      { key: "rally", icon: "⚔️", label: "Rally Lead" },
      { key: "train", icon: "🚂", label: "Train VIP" },
    ],
  },

  charter: {
    lead: "Rise of Dominion [RYsE] — Server 2254. We fight as one, hit our weekly goals, and support every commander in the hive.",
    rules: [
      { label: "Weekly VS Minimum", value: "43.0M", note: "excused absences tracked by R4/R5" },
      { label: "Weekly Tech Donations", value: "30,000", note: "consistent daily contributions" },
      { label: "Hive & Events", value: "Participate", note: "Marshall's Guard, Desert Storm & Zombie Siege" },
      { label: "Alliance Conduct", value: "Respect", note: "no unauthorized plundering, team-first attitude" },
    ],
    join: "Want to join [RYsE]? Contact R5 or any R4 on Server 2254 — active daily commanders welcome.",
  },

  footerMotto: "Server 2254 · [RYsE] Rise of Dominion · Together, we RYsE!",

  avatarPresets: [
    { id: "", label: "Auto" },
    { id: "adventurer:valkyrie", label: "Valkyrie" },
    { id: "adventurer:titan", label: "Titan" },
    { id: "adventurer:viper", label: "Viper" },
    { id: "adventurer:phoenix", label: "Phoenix" },
    { id: "adventurer:shadow", label: "Shadow" },
    { id: "adventurer:paladin", label: "Paladin" },
    { id: "bottts:mech-alpha", label: "Mech Alpha" },
    { id: "bottts:iron-vanguard", label: "Vanguard" },
    { id: "bottts:cyber-scout", label: "Cyber Scout" },
    { id: "bottts:steel-warden", label: "Warden" },
    { id: "pixel-art:tank-ace", label: "Tank Ace" },
    { id: "pixel-art:star-general", label: "General" },
    { id: "pixel-art:night-ops", label: "Night Ops" },
    { id: "lorelei:strategist", label: "Strategist" },
    { id: "lorelei:sentinel", label: "Sentinel" },
    { id: "avataaars:commander", label: "Commander" },
    { id: "fun-emoji:fire-king", label: "Fire King" },
    { id: "fun-emoji:cool-ace", label: "Cool Ace" },
  ],
};
