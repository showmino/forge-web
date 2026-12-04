// The pages the dashboard had before its four places (Home, Services,
// Activity, Docs, and Platform for admins), and where each went, so a bookmark
// or an old link still lands on what it meant. A query the old address had
// (/audit?service=payments) is passed on. Temporary (307): where they point
// may still move. One page's own address (/operations/<id>, /clusters/<name>,
// /templates/<name>) is unchanged and is not listed.
export const moved: { source: string; destination: string }[] = [
  { source: "/deployments", destination: "/activity?view=deploys" },
  { source: "/operations", destination: "/activity?view=running" },
  { source: "/audit", destination: "/activity?view=everything" },
  { source: "/clusters", destination: "/platform?tab=clusters" },
  { source: "/rules", destination: "/platform?tab=rules" },
  { source: "/adoption", destination: "/platform?tab=adoption" },
  { source: "/ownership", destination: "/platform?tab=teams" },
  // The Services page has each service's resources, and a filter for them.
  { source: "/resources", destination: "/services?resources=with" },
  // A team decides its approvals from Home; Platform lists every run.
  { source: "/approvals", destination: "/" },
  // Previews are on Home and on their service's page.
  { source: "/environments", destination: "/" },
  // Create starts with the templates.
  { source: "/templates", destination: "/create" },
];
