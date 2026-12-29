import { expect, test } from "@playwright/test";
import { E2E, loginAs } from "./fixtures";

/** 현장 목록: 하트(즐겨찾기)한 현장은 맨 위 「즐겨찾기」 묶음에 고정, 지역별/건설사별 묶기 */
test.describe("site list favorites", () => {
  test.beforeEach(async ({ page }) => {
    await loginAs(page, E2E.users.admin);
  });

  test.afterEach(async ({ page }) => {
    // 다른 시나리오에 남지 않게 하트를 지운다
    await page.request.delete(`/api/sites/${E2E.gs.siteId}/favorite`);
  });

  test("pins a hearted site to the top and keeps it after reload", async ({ page }) => {
    const sidebar = page.locator(".dash-sidebar");
    const saved = page.waitForResponse(
      (res) => res.url().endsWith(`/api/sites/${E2E.gs.siteId}/favorite`) && res.request().method() === "PUT",
    );
    await sidebar.getByRole("button", { name: `${E2E.gs.name} 즐겨찾기`, exact: true }).click();
    const res = await saved;
    expect(res.status(), await res.text()).toBe(200);

    const favGroup = sidebar.locator(".region-group--favorite");
    await expect(favGroup).toContainText(E2E.gs.name);
    // 맨 위 묶음
    await expect(sidebar.locator(".region-group").first()).toHaveClass(/region-group--favorite/);
    // 원래 묶음에서도 빠지지 않는다 (하트만 켜짐)
    await expect(
      sidebar.locator(".region-group:not(.region-group--favorite)").getByRole("button", {
        name: `${E2E.gs.name} 즐겨찾기 해제`,
      }),
    ).toHaveCount(1);

    const listed = await page.request.get("/api/sites/favorites");
    expect(listed.status(), await listed.text()).toBe(200);
    expect((await listed.json()).siteIds).toEqual([E2E.gs.siteId]);

    await page.reload();
    await expect(page.locator(".dash-sidebar .region-group--favorite")).toContainText(E2E.gs.name);

    // 즐겨찾기 묶음도 접고 펼 수 있다
    const fav = page.locator(".dash-sidebar .region-group--favorite");
    await fav.locator(".region-group-summary").click();
    await expect(fav).not.toHaveAttribute("open", "");
    await fav.locator(".region-group-summary").click();
    await expect(fav).toHaveAttribute("open", "");

    await page
      .locator(".dash-sidebar")
      .getByRole("button", { name: `${E2E.gs.name} 즐겨찾기 해제` })
      .first()
      .click();
    await expect(page.locator(".dash-sidebar .region-group--favorite")).toHaveCount(0);
  });

  test("groups the list by builder", async ({ page }) => {
    const sidebar = page.locator(".dash-sidebar");
    await sidebar.getByRole("button", { name: "건설사별" }).click();
    await expect(sidebar.locator(".region-group-name").filter({ hasText: "롯데건설" })).toHaveCount(1);
    await sidebar.getByRole("button", { name: "지역별" }).click();
    await expect(sidebar.locator(".region-group-name").filter({ hasText: "롯데건설" })).toHaveCount(0);
  });
});
