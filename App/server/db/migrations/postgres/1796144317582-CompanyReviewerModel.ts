import { MigrationInterface, QueryRunner } from "typeorm";

export class CompanyReviewerModel1796144317582 implements MigrationInterface {
    name = 'CompanyReviewerModel1796144317582'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "companies" ADD "reviewerModelId" character varying`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "companies" DROP COLUMN "reviewerModelId"`);
    }

}
