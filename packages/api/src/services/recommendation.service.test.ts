import { beforeEach, describe, expect, it, vi } from "vitest";
import { ValidationError } from "../errors.js";
import { hashCustomerId } from "../utils/customerIdHash.js";
import { pgResult } from "../utils/pg.test-helpers.js";
import { getRecommendations, toLocalTime } from "./recommendation.service.js";

const OUTLET_ID = "11111111-1111-1111-1111-111111111111";
const BRAND_ID = "33333333-3333-3333-3333-333333333333";
const RUN_ID = "22222222-2222-2222-2222-222222222222";
const CUSTOMER_RUN_ID = "44444444-4444-4444-4444-444444444444";
const AFFINITY_RUN_ID = "55555555-5555-5555-5555-555555555555";
const SECRET = "test-secret-0123456789abcdef0123456789abcdef";
const REQUEST = { outletId: OUTLET_ID, cart: [] };
const IDENTIFIED_REQUEST = { ...REQUEST, customerId: "6591234567" };
const NO_RECOMMENDATIONS = {
  recommendationId: null,
  runId: null,
  customerRunId: null,
  affinityRunId: null,
  daypart: null,
  items: [],
};

const queryMock = vi.fn();
const logErrorMock = vi.fn();
const fakePool = { query: queryMock } as any;
const logWarnMock = vi.fn();
const fakeLog = { error: logErrorMock, warn: logWarnMock } as any;

async function serveFor(request: any = REQUEST) {
  return getRecommendations(fakePool, fakeLog, BRAND_ID, request, SECRET);
}

async function recommend(request: any = REQUEST) {
  return (await serveFor(request)).response;
}

const NO_DETAIL_COLUMNS: Record<string, number | string[] | null> = {
  affinity_run_id: null,
  based_on: null,
  min_favourite_orders: 1,
  best_seller_max_rank: 3,
  best_seller_min_list_size: 10,
  outlet_rank: null,
  outlet_list_size: null,
};

function itemRow(itemId: string | null, daypart: string | null = "Lunch") {
  return {
    in_brand: true,
    run_id: RUN_ID,
    customer_run_id: null,
    daypart,
    external_item_id: itemId,
    source: itemId === null ? null : "outlet",
    ...NO_DETAIL_COLUMNS,
  };
}

function favouriteRow(itemId: string, runId: string | null = RUN_ID) {
  return {
    in_brand: true,
    run_id: runId,
    customer_run_id: CUSTOMER_RUN_ID,
    daypart: runId === null ? null : "Lunch",
    external_item_id: itemId,
    source: "customer",
    ...NO_DETAIL_COLUMNS,
  };
}

function relatedRow(itemId: string, basedOn: string[] | null) {
  return { ...favouriteRow(itemId), source: "related", based_on: basedOn };
}

function outletRow(itemId: string, outletRank: number, outletListSize: number) {
  return { ...itemRow(itemId), outlet_rank: outletRank, outlet_list_size: outletListSize };
}

async function servedItem(row: Record<string, unknown>) {
  queryMock.mockResolvedValueOnce(pgResult([row]));
  const result = await recommend();
  return result.items[0];
}

function queryParams(overrides: Record<number, unknown> = {}) {
  const params: unknown[] = [OUTLET_ID, null, [], null, BRAND_ID, [], null, []];
  for (const [index, value] of Object.entries(overrides)) {
    params[Number(index) - 1] = value;
  }
  return params;
}

function emptyOutletRow(inBrand = true) {
  return {
    in_brand: inBrand,
    run_id: null,
    customer_run_id: null,
    daypart: null,
    external_item_id: null,
    source: null,
    ...NO_DETAIL_COLUMNS,
  };
}

beforeEach(() => {
  queryMock.mockReset();
  logErrorMock.mockReset();
  logWarnMock.mockReset();
});

describe("getRecommendations", () => {
  it("returns the published items in order, ranked by position", async () => {
    queryMock.mockResolvedValueOnce(
      pgResult([itemRow("A"), itemRow("B"), itemRow("C")]),
    );

    const result = await recommend();

    expect(result).toStrictEqual({
      recommendationId: null,
      runId: RUN_ID,
      customerRunId: null,
      affinityRunId: null,
      daypart: "Lunch",
      items: [
        { itemId: "A", rank: 1, reason: "popular_at_outlet" },
        { itemId: "B", rank: 2, reason: "popular_at_outlet" },
        { itemId: "C", rank: 3, reason: "popular_at_outlet" },
      ],
    });
  });

  it("serves favourites with their own reason, keeping the query's order", async () => {
    queryMock.mockResolvedValueOnce(pgResult([favouriteRow("F1"), favouriteRow("F2")]));

    const result = await recommend({ ...REQUEST, customerId: "6591234567" });

    expect(result).toStrictEqual({
      recommendationId: expect.any(String),
      runId: RUN_ID,
      customerRunId: CUSTOMER_RUN_ID,
      affinityRunId: null,
      daypart: "Lunch",
      items: [
        { itemId: "F1", rank: 1, reason: "frequently_ordered" },
        { itemId: "F2", rank: 2, reason: "frequently_ordered" },
      ],
    });
  });

  it("returns the published affinity run id", async () => {
    queryMock.mockResolvedValueOnce(pgResult([{ ...favouriteRow("F1"), affinity_run_id: AFFINITY_RUN_ID }]));

    const result = await recommend({ ...REQUEST, customerId: "6591234567" });

    expect(result.affinityRunId).toBe(AFFINITY_RUN_ID);
  });

  it("returns an empty list when only an affinity run is published", async () => {
    queryMock.mockResolvedValueOnce(pgResult([{ ...emptyOutletRow(), affinity_run_id: AFFINITY_RUN_ID }]));

    expect(await recommend()).toStrictEqual(NO_RECOMMENDATIONS);
  });

  it("returns favourites when the outlet has no published run", async () => {
    queryMock.mockResolvedValueOnce(pgResult([favouriteRow("F1", null)]));

    expect(await recommend({ ...REQUEST, customerId: "6591234567" })).toStrictEqual({
      recommendationId: expect.any(String),
      runId: null,
      customerRunId: CUSTOMER_RUN_ID,
      affinityRunId: null,
      daypart: null,
      items: [{ itemId: "F1", rank: 1, reason: "frequently_ordered" }],
    });
  });

  it("reads the published runs with no limit by default", async () => {
    queryMock.mockResolvedValueOnce(pgResult([]));

    await recommend();

    expect(queryMock).toHaveBeenCalledWith(
      expect.stringContaining("published_runs"),
      queryParams(),
    );
  });

  it("removes each cart item id once and pairs favourites with each cart item id once", async () => {
    queryMock.mockResolvedValueOnce(pgResult([]));

    await recommend({
      ...REQUEST,
      cart: [
        { itemId: "A", qty: 1 },
        { itemId: "B", qty: 2 },
        { itemId: "A", qty: 1 },
      ],
    });

    expect(queryMock).toHaveBeenCalledWith(
      expect.any(String),
      queryParams({ 3: ["A", "B"], 6: ["A", "B"] }),
    );
  });

  it("removes excluded items together with the cart items, pairing with the cart items only", async () => {
    queryMock.mockResolvedValueOnce(pgResult([]));

    await recommend({
      ...REQUEST,
      cart: [{ itemId: "A", qty: 1 }],
      exclude: ["B", "A", "B"],
    });

    expect(queryMock).toHaveBeenCalledWith(
      expect.any(String),
      queryParams({ 3: ["A", "B"], 6: ["A"] }),
    );
  });

  it("passes each included item id once", async () => {
    queryMock.mockResolvedValueOnce(pgResult([]));

    await recommend({ ...REQUEST, include: ["C", "D", "C"] });

    expect(queryMock).toHaveBeenCalledWith(
      expect.any(String),
      queryParams({ 8: ["C", "D"] }),
    );
  });

  it("passes the order's local time as written", async () => {
    queryMock.mockResolvedValueOnce(pgResult([]));

    await recommend({ ...REQUEST, orderedAt: "2026-12-02T12:30:45+08:00" });

    expect(queryMock).toHaveBeenCalledWith(
      expect.any(String),
      queryParams({ 2: "12:30:00" }),
    );
  });

  it("ignores a daypart name sent by an older caller and serves the whole day", async () => {
    queryMock.mockResolvedValueOnce(pgResult([]));

    await recommend({ ...REQUEST, daypart: "Lunch" });

    expect(queryMock).toHaveBeenCalledWith(expect.any(String), queryParams());
  });

  it("passes the requested limit", async () => {
    queryMock.mockResolvedValueOnce(pgResult([]));

    await recommend({ ...REQUEST, limit: 10 });

    expect(queryMock).toHaveBeenCalledWith(
      expect.any(String),
      queryParams({ 4: 10 }),
    );
  });

  it.each([
    { label: "a mobile number", customerId: " 6591234567\t", normalised: "6591234567" },
    { label: "an email, lower-cased", customerId: "Tan@Mail.COM", normalised: "tan@mail.com" },
  ])("looks up $label by its hash, never the plain id", async ({ customerId, normalised }) => {
    queryMock.mockResolvedValueOnce(pgResult([]));

    await recommend({ ...REQUEST, customerId });

    expect(queryMock).toHaveBeenCalledWith(
      expect.any(String),
      queryParams({ 7: hashCustomerId(SECRET, normalised) }),
    );
  });

  it.each([
    ["has a leading +", "+6591234567"],
    ["uses the legacy name prefix", "tan-6591234567"],
    ["is too short", "6512345"],
    ["is not an email", "tan@mail"],
  ])("throws ValidationError without querying when the customer id %s", async (_name, customerId) => {
    await expect(recommend({ ...REQUEST, customerId })).rejects.toThrow(ValidationError);
    expect(queryMock).not.toHaveBeenCalled();
  });

  it.each([
    ["missing", undefined],
    ["null", null],
    ["blank", "  \r\n"],
  ])("treats a %s customer id as anonymous", async (_name, customerId) => {
    queryMock.mockResolvedValueOnce(pgResult([]));

    await recommend({ ...REQUEST, customerId });

    expect(queryMock).toHaveBeenCalledWith(expect.any(String), queryParams());
  });

  it("returns an empty list for an unknown or inactive outlet", async () => {
    queryMock.mockResolvedValueOnce(pgResult([]));

    expect(await recommend()).toStrictEqual(NO_RECOMMENDATIONS);
  });

  it("returns an empty list when there is no published run", async () => {
    queryMock.mockResolvedValueOnce(pgResult([emptyOutletRow()]));

    expect(await recommend()).toStrictEqual(NO_RECOMMENDATIONS);
  });

  it("returns the run with no items when the daypart has no stored items", async () => {
    queryMock.mockResolvedValueOnce(pgResult([itemRow(null, "Supper")]));

    expect(await recommend({ ...REQUEST, orderedAt: "2026-12-02T23:00:00+08:00" })).toStrictEqual({
      recommendationId: null,
      runId: RUN_ID,
      customerRunId: null,
      affinityRunId: null,
      daypart: "Supper",
      items: [],
    });
  });

  it("returns an empty list and logs a warning for another brand's outlet", async () => {
    queryMock.mockResolvedValueOnce(pgResult([emptyOutletRow(false)]));

    expect(await recommend()).toStrictEqual(NO_RECOMMENDATIONS);
    expect(logWarnMock).toHaveBeenCalledWith(
      expect.objectContaining({ outletId: OUTLET_ID }),
      expect.any(String),
    );
  });

  it("returns an empty list and logs the error when the query fails", async () => {
    const error = new Error("connection refused");
    queryMock.mockRejectedValueOnce(error);

    expect(await recommend()).toStrictEqual(NO_RECOMMENDATIONS);
    expect(logErrorMock).toHaveBeenCalledWith(
      expect.objectContaining({ err: error, outletId: OUTLET_ID }),
      expect.any(String),
    );
  });

  it("returns an empty list and logs the error when the brand has no serving config", async () => {
    queryMock.mockResolvedValueOnce(
      pgResult([
        {
          ...itemRow("A"),
          min_favourite_orders: null,
          best_seller_max_rank: null,
          best_seller_min_list_size: null,
        },
      ]),
    );

    expect(await recommend()).toStrictEqual(NO_RECOMMENDATIONS);
    expect(logErrorMock).toHaveBeenCalledWith(
      { outletId: OUTLET_ID, brandId: BRAND_ID },
      expect.any(String),
    );
  });

  it("accepts and ignores fields it does not know", async () => {
    queryMock.mockResolvedValueOnce(pgResult([]));

    await expect(
      recommend({ ...REQUEST, tableNo: "12", cart: [{ itemId: "A", qty: 1, note: "x" }] }),
    ).resolves.toStrictEqual(NO_RECOMMENDATIONS);
  });

  it.each([
    ["outletId is not a uuid", { ...REQUEST, outletId: "outlet-1" }],
    ["cart is missing", { outletId: OUTLET_ID }],
    ["orderedAt has no offset", { ...REQUEST, orderedAt: "2026-12-02T12:30:00" }],
    ["orderedAt is only a time", { ...REQUEST, orderedAt: "12:30" }],
    ["orderedAt is blank", { ...REQUEST, orderedAt: "" }],
    ["limit is above 50", { ...REQUEST, limit: 51 }],
    ["exclude has more than 200 items", { ...REQUEST, exclude: Array(201).fill("A") }],
    ["exclude has a blank item id", { ...REQUEST, exclude: [""] }],
    ["include has more than 500 items", { ...REQUEST, include: Array(501).fill("A") }],
    ["include has a blank item id", { ...REQUEST, include: [""] }],
  ])("throws ValidationError without querying when %s", async (_name, request) => {
    await expect(recommend(request)).rejects.toThrow(ValidationError);
    expect(queryMock).not.toHaveBeenCalled();
  });

  describe("reason detail", () => {
    it("never gives a favourite detail, even with outlet rank columns set", async () => {
      expect(await servedItem({ ...favouriteRow("F1"), outlet_rank: 1, outlet_list_size: 10 })).toStrictEqual({
        itemId: "F1",
        rank: 1,
        reason: "frequently_ordered",
      });
    });

    it("lists the cart items a favourite goes with, at most 3, in the query's order", async () => {
      expect(await servedItem({ ...favouriteRow("F1"), based_on: ["C2", "C1", "C4", "C3"] })).toStrictEqual({
        itemId: "F1",
        rank: 1,
        reason: "frequently_ordered",
        detail: { basedOn: ["C2", "C1", "C4"] },
      });
    });

    it.each([
      ["null", null],
      ["empty", []],
    ])("gives a favourite no detail when its cart items are %s", async (_name, basedOn) => {
      expect((await servedItem({ ...favouriteRow("F1"), based_on: basedOn })).detail).toBeUndefined();
    });

    it("serves a related item with its own reason, listing at most 3 favourites it goes with", async () => {
      expect(await servedItem(relatedRow("R1", ["F2", "F1", "F4", "F3"]))).toStrictEqual({
        itemId: "R1",
        rank: 1,
        reason: "related_to_favourite",
        detail: { basedOn: ["F2", "F1", "F4"] },
      });
    });

    it("never marks a related item a best seller, even with outlet rank columns set", async () => {
      expect(
        await servedItem({ ...relatedRow("R1", ["F1"]), outlet_rank: 1, outlet_list_size: 10 }),
      ).toStrictEqual({
        itemId: "R1",
        rank: 1,
        reason: "related_to_favourite",
        detail: { basedOn: ["F1"] },
      });
    });

    it("keeps the query's order across favourites and related items", async () => {
      queryMock.mockResolvedValueOnce(pgResult([favouriteRow("F1"), relatedRow("R1", ["F1"]), favouriteRow("F2")]));

      const result = await recommend(IDENTIFIED_REQUEST);

      expect(result.items.map((item) => [item.itemId, item.rank, item.reason])).toStrictEqual([
        ["F1", 1, "frequently_ordered"],
        ["R1", 2, "related_to_favourite"],
        ["F2", 3, "frequently_ordered"],
      ]);
    });

    it("never gives a popular item basedOn", async () => {
      expect(await servedItem({ ...itemRow("A"), based_on: ["C1"] })).toStrictEqual({
        itemId: "A",
        rank: 1,
        reason: "popular_at_outlet",
      });
    });

    it.each([
      { label: "marks", outletRank: 3, listSize: 10, detail: { bestSeller: true } },
      { label: "does not mark", outletRank: 4, listSize: 10, detail: undefined },
      { label: "does not mark", outletRank: 3, listSize: 9, detail: undefined },
    ])(
      "$label a best seller at stored rank $outletRank of a $listSize-item list",
      async ({ outletRank, listSize, detail }) => {
        expect(await servedItem(outletRow("A", outletRank, listSize))).toStrictEqual({
          itemId: "A",
          rank: 1,
          reason: "popular_at_outlet",
          ...(detail && { detail }),
        });
      },
    );

    describe("with a custom serving config", () => {
      it("marks best sellers from the configured rank and list size", async () => {
        expect(
          (await servedItem({ ...outletRow("A", 5, 6), best_seller_max_rank: 5, best_seller_min_list_size: 6 }))
            .detail,
        ).toStrictEqual({ bestSeller: true });
        expect(
          (await servedItem({ ...outletRow("A", 3, 10), best_seller_max_rank: 2 })).detail,
        ).toBeUndefined();
        expect(
          (await servedItem({ ...outletRow("A", 1, 10), best_seller_min_list_size: 11 })).detail,
        ).toBeUndefined();
      });
    });
  });
});

describe("toLocalTime", () => {
  it.each([
    ["a positive offset", "2026-12-02T12:30:45+08:00", "12:30:00"],
    ["UTC", "2026-12-02T12:30:00Z", "12:30:00"],
    ["a negative offset and fractional seconds", "2026-12-02T23:59:59.999-05:00", "23:59:00"],
    ["a lower-case separator", "2026-12-02t07:05:00+08:00", "07:05:00"],
    ["a leap second", "2026-12-31T07:59:60+08:00", "07:59:00"],
  ])("keeps the wall-clock minute as written with %s", (_name, orderedAt, expected) => {
    expect(toLocalTime(orderedAt)).toBe(expected);
  });

  it("returns null when no time is sent", () => {
    expect(toLocalTime(undefined)).toBeNull();
  });
});

describe("getRecommendations serve", () => {
  it("identifies a response with items and returns its serve, items in rank order", async () => {
    queryMock.mockResolvedValueOnce(pgResult([itemRow("A"), itemRow("B")]));

    const { response, serve } = await serveFor({ ...IDENTIFIED_REQUEST, orderedAt: "2026-12-02T12:30:00+08:00" });

    expect(response.recommendationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(serve).toStrictEqual({
      id: response.recommendationId,
      brandId: BRAND_ID,
      storedCustomerId: hashCustomerId(SECRET, "6591234567"),
      outletId: OUTLET_ID,
      daypart: "Lunch",
      runId: RUN_ID,
      customerRunId: null,
      affinityRunId: null,
      itemIds: ["A", "B"],
      reasons: ["popular_at_outlet", "popular_at_outlet"],
    });
  });

  it("gives every response its own id", async () => {
    queryMock.mockResolvedValue(pgResult([itemRow("A")]));

    const first = await recommend(IDENTIFIED_REQUEST);
    const second = await recommend(IDENTIFIED_REQUEST);

    expect(first.recommendationId).not.toBe(second.recommendationId);
  });

  it("has no id and no serve for an anonymous customer, who cannot give feedback", async () => {
    queryMock.mockResolvedValueOnce(pgResult([itemRow("A")]));

    const { response, serve } = await serveFor();

    expect(response.items).toHaveLength(1);
    expect(response.recommendationId).toBeNull();
    expect(serve).toBeNull();
  });

  it("keeps an identified customer's serve with the hashed customer id, never the plain one", async () => {
    queryMock.mockResolvedValueOnce(pgResult([favouriteRow("F1")]));

    const { serve } = await serveFor({ ...REQUEST, customerId: "6591234567" });

    expect(serve).toMatchObject({
      customerRunId: CUSTOMER_RUN_ID,
      reasons: ["frequently_ordered"],
      storedCustomerId: hashCustomerId(SECRET, "6591234567"),
    });
    expect(JSON.stringify(serve)).not.toContain("6591234567");
  });

  it.each([
    ["the run has no items for the daypart", () => queryMock.mockResolvedValueOnce(pgResult([itemRow(null, "Supper")]))],
    ["the outlet is unknown", () => queryMock.mockResolvedValueOnce(pgResult([]))],
    ["the query fails", () => queryMock.mockRejectedValueOnce(new Error("connection refused"))],
  ])("has no id and no serve when %s", async (_name, arrange) => {
    arrange();

    const { response, serve } = await serveFor(IDENTIFIED_REQUEST);

    expect(response.recommendationId).toBeNull();
    expect(serve).toBeNull();
  });
});
