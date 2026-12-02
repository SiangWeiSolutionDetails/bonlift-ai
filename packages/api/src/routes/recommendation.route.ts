import {
  RecommendationRequestSchema,
  RecommendationRequestSchemaType,
  RecommendationResponseSchema,
  ServingErrorResponseSchemas,
} from "@bonlift-ai/contracts";
import { getPool } from "@bonlift-ai/db";
import { FastifyInstance } from "fastify";
import { readCustomerIdSecret } from "../config/env.js";
import { createRecommendationServeHook } from "../plugins/recommendationServes.js";
import { getRecommendations } from "../services/recommendation.service.js";

export async function recommendationRoutes(app: FastifyInstance) {
  app.post<{ Body: RecommendationRequestSchemaType }>(
    "/recommendations",
    {
      schema: {
        summary: "Recommendations for an order",
        description:
          "Returns a ranked list of items to suggest for an order at an outlet. For an identified customer it is " +
          "that customer's favourites, followed by items often ordered with them; for an anonymous customer, or one " +
          "with nothing personal to show, it is the items popular at the outlet. All are for the time-of-day period " +
          "`orderedAt` falls in (returned as `daypart`), or the whole day when `orderedAt` is missing, falls outside every " +
          "period, or the brand has no periods. Favourites that go with an item in the cart come first, and the rest " +
          "follow in the customer's usual order. When you ask for 2 or more items, one slot is kept for a related " +
          "item when there is one. For an identified customer, an item shown and not accepted moves below the items " +
          "not shown recently for a while (set per brand), so the same favourite is not first every time. Items in " +
          "the cart or in `exclude` are never returned, and neither are items an identified customer rejected " +
          "recently (see `POST /v1/feedback`). Apply your own availability and dietary filters before " +
          "display, and show the top items. Any failure on our side returns an empty list, so the order can always " +
          "continue.\n\n" +
          "Every item has one `reason`, which says why it was picked. Its optional `detail` adds facts for stronger " +
          "wording, and each fact is omitted when it does not apply. Show the strongest wording available, e.g. " +
          "\"Best seller here\" when `bestSeller` is sent and \"Popular here\" when it is not.\n\n" +
          "**Reasons**\n\n" +
          "| Reason | When it is used | Detail it can come with |\n" +
          "|---|---|---|\n" +
          "| `frequently_ordered` | One of this customer's favourites in the served `daypart`. Only for an identified " +
          "customer. | `basedOn` |\n" +
          "| `related_to_favourite` | Often ordered with this customer's favourites, but not one of them. Only for an " +
          "identified customer. | `basedOn` |\n" +
          "| `popular_at_outlet` | Popular at this outlet in the served `daypart`. Used when there are no favourites " +
          "or related items to show. | `bestSeller` |\n\n" +
          "**Detail**\n\n" +
          "| Field | Meaning | Example wording |\n" +
          "|---|---|---|\n" +
          "| `basedOn` | A favourite that goes with an item in the cart: the cart item ids, strongest first. Use the " +
          "first one. | \"Your usual, goes with your Kopi\" |\n" +
          "| `basedOn` | A related item: the customer's favourite item ids it is often ordered with, strongest " +
          "first. Use the first one. | \"Goes with your usual Kopi\" |\n" +
          "| `bestSeller` | One of the top sellers at this outlet in the served `daypart`, sent only when the outlet " +
          "has enough ranked items. | \"Best seller here\" |\n\n" +
          "New reasons and detail fields may be added: treat an unknown reason as a generic recommendation and ignore " +
          "fields you do not know.",
        tags: ["Recommendations"],
        body: RecommendationRequestSchema,
        response: { 200: RecommendationResponseSchema, ...ServingErrorResponseSchemas },
      },
      onResponse: createRecommendationServeHook(getPool),
    },
    async (request) => {
      const pool = getPool();
      // Set by the /v1 API key hook, which rejects the request before this handler without a brand.
      const { response, serve } = await getRecommendations(
        pool,
        request.log,
        request.servingBrandId as string,
        request.body,
        readCustomerIdSecret(),
      );
      request.recommendationServe = serve;
      return response;
    },
  );
}
