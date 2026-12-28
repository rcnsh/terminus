# Every API route is under /api

The API and the website shared root paths, and `/pair` was both a page and an API route (dd5b8d72). Moving every API route under `/api` stops new routes and pages colliding. Some paths stay at the root because they are already out in the world: the pages, `/auth/verify` and `/auth/approve` (links in emails already sent), `/download/*` (the Mac's update feed is built into every copy) and `/map/*`. The API's old root paths are not served: the apps that called them are out of use.
