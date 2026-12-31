import test from "node:test";
import assert from "node:assert/strict";
import { companiesMatch, rolesMatch } from "./match.js";
import { findDuplicate, companyRows } from "./sheet.js";

/** Checks every pair in both directions. */
function checkPairs(match, expected, pairs) {
  for (const [a, b] of pairs) {
    test(`${match.name}: "${a}" ${expected ? "=" : "≠"} "${b}"`, () => {
      assert.equal(match(a, b), expected);
      assert.equal(match(b, a), expected);
    });
  }
}

checkPairs(companiesMatch, true, [
  ["Stripe", "Stripe, Inc."],
  ["stripe", "STRIPE"],
  ["Amazon", "Amazon.com, Inc."],
  ["Applied Materials", "Applied"],
  ["Scale AI", "ScaleAI"],
  ["TikTok", "TikTok/ByteDance"],
  ["Facebook", "Meta (Facebook)"],
  ["Coca-Cola", "Coca Cola"],
]);
checkPairs(companiesMatch, false, [
  ["Stripe", "Square"],
  ["Meta", "Metabase"],
  ["Ramp", "Trampoline"],
  ["", "Stripe"],
  [undefined, "Stripe"],
]);

checkPairs(rolesMatch, true, [
  ["Software Engineer Intern", "Software Engineer Intern - Summer 2027"],
  ["Software Engineer Intern", "Software Engineering Internship (Fall 2026)"],
  ["SWE Intern", "Software Engineer Intern, Summer 2027"],
  ["Software Engineer, New Grad", "New Grad Software Engineer 2027"],
  ["Front-End Engineer", "Frontend Engineer"],
  ["Software Engineer II", "Software Engineer 2"],
  ["Software Engineer Intern", "Software Engineer Intern, Payments"],
  ["Intern", "Internship - Summer 2027"],
]);
checkPairs(rolesMatch, false, [
  ["SWE Intern", "Data Science Intern"],
  ["Software Engineer Intern", "Hardware Engineer Intern"],
  ["Software Engineer Intern", "Machine Learning Engineer Intern"],
  ["Data Science Intern", "Data Engineering Intern"],
  ["Backend Software Engineer", "Frontend Software Engineer"],
  ["Software Engineer Intern", "Software Engineer"],
  ["Software Engineer Intern", "Software Engineer, New Grad"],
  ["Software Engineer I", "Software Engineer II"],
  ["Product Manager Intern", "Product Design Intern"],
  ["Intern", "Software Engineer Intern"],
  ["", ""],
  ["", "Software Engineer Intern"],
]);

const tracker = {
  headers: ["Name", "Role", "Date Applied", "Status"],
  rows: [
    ["Stripe", "Software Engineer Intern", "9/1/26", "applied"],
    ["Stripe", "Data Science Intern", "9/2/26"],
    ["Square", "Software Engineer Intern", "9/3/26"],
    [],
  ],
};

test("findDuplicate finds the reworded job", () => {
  assert.ok(findDuplicate(tracker, "Stripe, Inc.", "Software Engineer Intern - Summer 2027"));
});
test("findDuplicate allows a different role at the same company", () => {
  assert.equal(findDuplicate(tracker, "Stripe", "Hardware Engineer Intern"), null);
});
test("companyRows lists every row for the company and marks the same role", () => {
  assert.deepEqual(companyRows(tracker, ["rejection", "pending", "offer"], "Stripe, Inc.", "SWE Intern"), [
    { company: "Stripe", role: "Software Engineer Intern", date: "9/1/26", statusKey: "rejection", sameRole: true },
    { company: "Stripe", role: "Data Science Intern", date: "9/2/26", statusKey: "pending", sameRole: false },
  ]);
});
