import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { AppDataSource } from "../db/datasource.js";
import { AIEmployee } from "../db/entities/AIEmployee.js";
import { AIModel } from "../db/entities/AIModel.js";
import { Company } from "../db/entities/Company.js";
import { User } from "../db/entities/User.js";
import { closeTestDb, initTestDb, insert, resetTestDb } from "../test/dbHarness.js";
import { insertEmployeeModel } from "../test/modelFixtures.js";
import { clearModelPins } from "./models.js";
import {
  ReviewerModelError,
  resolveReviewerModel,
  reviewerSettings,
  reviewerStrength,
  setReviewerModel,
} from "./reviewerModel.js";

/**
 * The Reviewer is the company's strongest connected model unless an owner
 * picks one, and the asking employee's own model only when the company has
 * nothing else that answers.
 */

before(initTestDb);
after(closeTestDb);

let company: Company;
let employee: AIEmployee;

const connected = JSON.stringify({ apiKeyEncrypted: "sealed" });

beforeEach(async () => {
  await resetTestDb();
  const owner = await insert(User, { email: "owner@seller.test", name: "Owner", passwordHash: "x" });
  company = await insert(Company, { name: "Seller", slug: "seller", ownerId: owner.id });
  employee = await insert(AIEmployee, {
    companyId: company.id,
    name: "Jo",
    slug: "jo",
    role: "Sales",
    soulBody: "",
  });
});

async function model(fields: Partial<AIModel>): Promise<AIModel> {
  return insert(AIModel, {
    companyId: company.id,
    provider: "anthropic",
    model: "claude-x",
    authMode: "apikey",
    configJson: connected,
    ...fields,
  });
}

test("frontier families outrank an unidentified endpoint; size helps a custom one a little", () => {
  const opus = reviewerStrength({ provider: "anthropic", model: "claude-opus-5-5", authMode: "apikey" });
  const sonnet = reviewerStrength({ provider: "anthropic", model: "claude-sonnet-5-5", authMode: "apikey" });
  const gpt = reviewerStrength({ provider: "openai", model: "gpt-5.2", authMode: "apikey" });
  const mini = reviewerStrength({ provider: "openai", model: "gpt-5-mini", authMode: "apikey" });
  const small = reviewerStrength({ provider: "custom", model: "Qwen/Qwen3.8-27B", authMode: "customEndpoint" });
  const large = reviewerStrength({ provider: "custom", model: "llama-4-405b", authMode: "customEndpoint" });
  assert.ok(opus > gpt && gpt > sonnet && sonnet > mini && mini > small);
  assert.ok(large > small);
});

test("automatic picks the most capable connected model, ahead of the employee's own", async () => {
  await insertEmployeeModel({
    employeeId: employee.id,
    provider: "custom",
    model: "Qwen/Qwen3.8-27B",
    authMode: "customEndpoint",
    configJson: JSON.stringify({ baseURLEncrypted: "sealed", modelId: "Qwen/Qwen3.8-27B" }),
    isActive: true,
  });
  const opus = await model({ model: "claude-opus-5-5" });
  await model({ model: "claude-opus-6", configJson: "{}" }); // not connected

  const resolved = await resolveReviewerModel(company.id, { employeeId: employee.id });
  assert.equal(resolved?.model.id, opus.id);
  assert.equal(resolved?.source, "automatic");
});

test("an owner's pick wins; removing it returns the company to automatic", async () => {
  const opus = await model({ model: "claude-opus-5-5" });
  const sonnet = await model({ model: "claude-sonnet-5-5" });
  await setReviewerModel(company.id, sonnet.id);
  assert.equal((await resolveReviewerModel(company.id))?.model.id, sonnet.id);
  assert.deepEqual(await reviewerSettings(company.id), {
    chosenModelId: sonnet.id,
    automaticModelId: opus.id,
    effectiveModelId: sonnet.id,
    source: "chosen",
  });

  await clearModelPins(AppDataSource.manager, sonnet.id);
  const after = await AppDataSource.getRepository(Company).findOneBy({ id: company.id });
  assert.equal(after?.reviewerModelId, null);
  assert.equal((await resolveReviewerModel(company.id))?.model.id, opus.id);
});

test("a pick that can't answer falls back, and with nothing connected the employee's own model checks", async () => {
  const broken = await model({ model: "claude-opus-5-5", configJson: "{}" });
  await setReviewerModel(company.id, broken.id);
  assert.equal(await resolveReviewerModel(company.id), null, "nothing connected, no employee named");

  const own = await insertEmployeeModel({
    employeeId: employee.id,
    provider: "anthropic",
    model: "claude-haiku-5",
    configJson: connected,
    isActive: true,
  });
  const resolved = await resolveReviewerModel(company.id, { employeeId: employee.id });
  assert.equal(resolved?.model.id, own.id);
  assert.equal(resolved?.source, "automatic", "the employee's connected model is a company model too");
});

test("only the company's own models can be picked", async () => {
  await assert.rejects(
    setReviewerModel(company.id, "00000000-0000-4000-8000-000000000000"),
    ReviewerModelError,
  );
  await setReviewerModel(company.id, null);
  const row = await AppDataSource.getRepository(Company).findOneBy({ id: company.id });
  assert.equal(row?.reviewerModelId, null);
});
