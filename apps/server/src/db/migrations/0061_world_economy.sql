-- 店铺的经济：顾客的钱进营收池，工资、房租从池里扣。
-- 池子独立于店主个人钱包——店主是经营者，不是出资人；把他和店铺绑在一起，
-- 一个 NPC 的钱包就会被工资和补货抽干，而他又永远不会去消费。

ALTER TABLE world_businesses ADD COLUMN IF NOT EXISTS balance INTEGER NOT NULL DEFAULT 0;
-- 每天的房租，从营收池扣；池子不够就记欠租，不强制关门
ALTER TABLE world_businesses ADD COLUMN IF NOT EXISTS rent INTEGER NOT NULL DEFAULT 0;

-- 进价：每卖出一件，按「售价 − 进价」计入毛利
ALTER TABLE world_products ADD COLUMN IF NOT EXISTS cost INTEGER NOT NULL DEFAULT 0;
-- 每天补到这个量；NULL 表示不限量，不需要补
ALTER TABLE world_products ADD COLUMN IF NOT EXISTS restock_to INTEGER;

CREATE TABLE IF NOT EXISTS world_business_ledger (
  id              TEXT PRIMARY KEY,
  world_id        TEXT NOT NULL REFERENCES worlds(id) ON DELETE CASCADE,
  business_id     TEXT NOT NULL REFERENCES world_businesses(id) ON DELETE CASCADE,
  -- sale / wage / rent / restock / adjust
  kind            TEXT NOT NULL,
  -- 有符号：支出为负
  amount          INTEGER NOT NULL,
  balance_after   INTEGER NOT NULL,
  memo            TEXT NOT NULL DEFAULT '',
  -- 唯一约束是幂等的唯一保障：同一笔重放只能产生一条记录
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at      BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_wbl_business ON world_business_ledger(business_id, created_at DESC);
