import { MigrationInterface, QueryRunner } from "typeorm";

export class AccountFacts1796157202379 implements MigrationInterface {
    name = 'AccountFacts1796157202379'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "account_facts" ("id" varchar PRIMARY KEY NOT NULL, "companyId" varchar NOT NULL, "customerId" varchar NOT NULL, "subject" varchar NOT NULL, "subjectKey" varchar NOT NULL, "body" text NOT NULL, "observedAt" datetime NOT NULL, "sourceKind" varchar NOT NULL, "sourceId" varchar, "sourceLabel" varchar NOT NULL DEFAULT (''), "recordedByEmployeeId" varchar, "recordedByUserId" varchar, "supersededAt" datetime, "supersededById" varchar, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "updatedAt" datetime NOT NULL DEFAULT (datetime('now')))`);
        await queryRunner.query(`CREATE INDEX "IDX_f28af36ef620428f2d173654cf" ON "account_facts" ("companyId", "createdAt") `);
        await queryRunner.query(`CREATE INDEX "IDX_54d86abac2527ddff02ba1ab64" ON "account_facts" ("companyId", "customerId", "supersededAt") `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX "IDX_54d86abac2527ddff02ba1ab64"`);
        await queryRunner.query(`DROP INDEX "IDX_f28af36ef620428f2d173654cf"`);
        await queryRunner.query(`DROP TABLE "account_facts"`);
    }

}
