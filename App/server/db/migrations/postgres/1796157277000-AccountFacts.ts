import { MigrationInterface, QueryRunner } from "typeorm";

export class AccountFacts1796157277000 implements MigrationInterface {
    name = 'AccountFacts1796157277000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "account_facts" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "companyId" character varying NOT NULL, "customerId" character varying NOT NULL, "subject" character varying NOT NULL, "subjectKey" character varying NOT NULL, "body" text NOT NULL, "observedAt" TIMESTAMP WITH TIME ZONE NOT NULL, "sourceKind" character varying NOT NULL, "sourceId" character varying, "sourceLabel" character varying NOT NULL DEFAULT '', "recordedByEmployeeId" character varying, "recordedByUserId" character varying, "supersededAt" TIMESTAMP WITH TIME ZONE, "supersededById" character varying, "createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "PK_6b1997aeacfbff7004de4762544" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_f28af36ef620428f2d173654cf" ON "account_facts" ("companyId", "createdAt") `);
        await queryRunner.query(`CREATE INDEX "IDX_54d86abac2527ddff02ba1ab64" ON "account_facts" ("companyId", "customerId", "supersededAt") `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX "public"."IDX_54d86abac2527ddff02ba1ab64"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_f28af36ef620428f2d173654cf"`);
        await queryRunner.query(`DROP TABLE "account_facts"`);
    }

}
