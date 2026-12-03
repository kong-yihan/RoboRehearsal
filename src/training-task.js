export const TRAINING_FIELDS = Object.freeze({
  duration: { label: "每回合仿真秒数", min: 4, max: 12, step: 1, value: 6 },
  evaluations: { label: "候选策略数", min: 4, max: 48, step: 1, value: 16 },
  forwardWeight: { label: "前进权重", min: 0.25, max: 4, step: 0.05, value: 1 },
  lateralWeight: { label: "侧偏权重", min: 0, max: 4, step: 0.05, value: 1.5 },
  fallPenalty: { label: "跌倒惩罚", min: 2, max: 30, step: 0.25, value: 10 },
});

export const DEFAULT_TASK = Object.freeze(Object.fromEntries(
  Object.entries(TRAINING_FIELDS).map(([key, field]) => [key, field.value]),
));

export function validateTask(task) {
  if (!task || typeof task !== "object" || Array.isArray(task)
    || Object.keys(task).length !== Object.keys(TRAINING_FIELDS).length) throw new Error("训练任务字段不完整或含有未知字段。");
  return Object.fromEntries(Object.entries(TRAINING_FIELDS).map(([key, { label, min, max, step }]) => {
    const value = task[key];
    if (!Number.isFinite(value) || value < min || value > max || (step === 1 && !Number.isInteger(value))) {
      throw new Error(`${label}须在 ${min} 到 ${max} 之间${step === 1 ? "，并使用整数" : ""}。`);
    }
    return [key, value];
  }));
}
