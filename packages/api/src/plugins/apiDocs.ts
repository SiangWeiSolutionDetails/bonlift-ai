import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import type { FastifyInstance } from "fastify";

const PUBLIC_PREFIX = "/v1/";

// Must be registered before any route: @fastify/swagger collects schemas through the onRoute hook.
export function registerApiDocs(app: FastifyInstance) {
  app.register(swagger, {
    openapi: {
      // Minor bumps: new optional fields and reasons; removing `at` breaks no caller because unknown fields are ignored.
      // 1.2.0 also checks `channel` against the API key's channel (400 on mismatch), which only applies to keys with a channel.
      // 1.3.0 checks customerId: a mobile number with country code and no "+", or an email; anything else is a 400.
      // 1.4.0 adds the optional `detail` per recommended item, with the facts behind its reason.
      // 1.5.0 renames the item affinity reason goes_with_cart to often_ordered_with. Breaking in principle, kept in /v1
      // only because no partner consumed /v1/item-affinity yet. Also documents every reason and detail field.
      // 1.6.0 /v1/recommendations serves one source: the customer's favourites, else the outlet's popular items.
      // goes_with_cart is no longer sent there and affinityRunId is always null; both stay in the schema for /v1.
      // 1.7.0 favourites that go with an item in the cart come first (with `basedOn`); affinityRunId is the item
      // affinity run used for that ordering, null when the brand has none.
      // 1.8.0 adds `recommendationId` to /v1/recommendations and POST /v1/recommendations/{recommendationId}/feedback;
      // items an identified customer rejected recently are no longer recommended to them. Feedback documents its 500
      // (retry), unlike /v1/recommendations, which returns an empty list on failure. Feedback requires customerId (400
      // without it), and anonymous responses have a null recommendationId and are not recorded.
      // 1.10.0 adds optional `outletId` and `customerId` to /v1/item-affinity and `recommendationId` to its response,
      // for feedback through the recommendations feedback endpoint; items the customer rejected recently are not
      // returned.
      // 1.11.0 replaces POST /v1/recommendations/{recommendationId}/feedback with POST /v1/feedback, `recommendationId`
      // now optional in the body. The customer's preference is recorded with or without it; it only links the feedback
      // to a serve. Breaking in principle, kept in /v1 only because no partner consumed feedback yet.
      // 1.12.0 removes `recommendationId` from the /v1/recommendations and /v1/item-affinity responses and from the
      // POST /v1/feedback body (still accepted and ignored there): feedback only records the customer's preference.
      // Breaking in principle, kept in /v1 for the same reason.
      // 1.13.0 restores `recommendationId` on the /v1/recommendations and /v1/item-affinity responses and as an
      // optional field on POST /v1/feedback, which links the feedback to that response for tracking. The customer's
      // preference is recorded either way.
      // 2.0.0 replaces the `daypart` request field of /v1/recommendations with `orderedAt` (local date-time with its
      // offset): the daypart is picked from the time as written, and the response's `daypart` says which one was
      // served. A `daypart` still sent is ignored like any unknown field, so the whole day is served. Breaking, kept in
      // /v1 because no partner calls it in production yet.
      info: { title: "BonLift AI Serving API", version: "2.0.0" },
      components: {
        securitySchemes: {
          apiKey: { type: "apiKey", in: "header", name: "x-api-key" },
        },
      },
      security: [{ apiKey: [] }],
    },
    // Only the public serving routes are documented; admin routes stay out of the spec.
    transform: ({ schema, url }) => ({
      schema: url.startsWith(PUBLIC_PREFIX) ? schema : { ...schema, hide: true },
      url,
    }),
  });

  app.register(swaggerUi, { routePrefix: "/docs" });
}
