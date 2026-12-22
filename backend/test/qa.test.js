import assert from 'node:assert/strict';
import { after, test } from 'node:test';

process.env.IKQA_DB = ':memory:';
const { closeDb } = await import('../src/db.js');
const { saveAiConfig } = await import('../src/llm.js');
const { createMaterial } = await import('../src/materials.js');
const { answerQuestion } = await import('../src/qa.js');
after(closeDb);

const admin = { id: 1, role: 'admin', display_name: '管理员' };
const staff = { id: 2, role: 'staff', display_name: '业务人员' };
saveAiConfig({ enabled: true, baseUrl: 'http://model.test/v1', model: 'test' });
createMaterial(admin, {
  title: '机关考勤制度', category: '制度流程', level: 'internal',
  content: '旷工的处理：遵照《公务员法》有关规定执行。'
}, 'test');

for (const streaming of [false, true]) {
  test((streaming ? '流式' : '普通') + '问答在命中和低置信时请求模型，未命中和无权限时跳过', async (t) => {
    const request = t.mock.method(globalThis, 'fetch', async () => Response.json({
      choices: [{ message: { content: '遵照《公务员法》有关规定执行。【P1】' } }]
    }));
    const events = [];
    const ask = (user, question) => answerQuestion({
      user, question, persist: false,
      onEvent: streaming ? (event) => events.push(event) : undefined
    });

    const miss = await ask(admin, '食堂本周菜单是什么');
    const denied = await ask(staff, '旷工的处理');
    assert.equal(miss.outcome, 'miss');
    assert.equal(denied.outcome, 'denied');
    assert.equal(denied.answer, miss.answer);
    assert.equal(miss.answer, '未查询到相关知识点');
    for (const result of [miss, denied]) {
      assert.equal(result.publicOutcome, 'no_evidence');
      assert.equal(result.aiUsed, false);
      assert.deepEqual(result.citations, []);
    }
    assert.equal(request.mock.callCount(), 0);
    if (streaming) {
      assert.deepEqual(events, [miss, denied].map(({ answer }) => ({ type: 'replace', text: answer })));
    }

    const low = await ask(admin, '旷工');
    assert.equal(request.mock.callCount(), 1);
    const body = JSON.parse(request.mock.calls[0].arguments[1].body);
    assert.match(body.messages.at(-1).content, /旷工的处理：遵照《公务员法》有关规定执行/);
    assert.equal(low.outcome, 'low_confidence');
    assert.equal(low.publicOutcome, 'low_confidence');
    assert.equal(low.aiUsed, true);
    assert.match(low.answer, /置信度较低/);
    assert.equal(low.citations[0].title, '机关考勤制度');
    if (streaming) {
      const streamed = events.filter((event) => event.type === 'delta').map((event) => event.text).join('');
      assert.equal(streamed, low.answer);
      events.length = 0;
    }

    const hit = await ask(admin, '旷工的处理');
    assert.equal(request.mock.callCount(), 2);
    assert.equal(hit.aiUsed, true);
    assert.equal(hit.citations[0].title, '机关考勤制度');
    if (streaming) assert.ok(events.some((event) => event.type === 'delta' && event.text === hit.answer));
  });
}

test('低置信时模型缺少引用或调用失败，回退至相关原文', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json({
    choices: [{ message: { content: '按一般经验处理。' } }]
  }));
  request.mock.mockImplementationOnce(async () => new Response(null, { status: 503 }));
  for (const onEvent of [undefined, () => {}]) {
    const result = await answerQuestion({ user: admin, question: '旷工', persist: false, onEvent });
    assert.equal(result.outcome, 'low_confidence');
    assert.equal(result.aiUsed, false);
    assert.match(result.answer, /置信度较低/);
    assert.match(result.answer, /遵照《公务员法》有关规定执行/);
    assert.doesNotMatch(result.answer, /一般经验/);
    assert.equal(result.citations[0].title, '机关考勤制度');
  }
  assert.equal(request.mock.callCount(), 2);
});

test('模型未给出引用时仅展示本地原文，流式响应中也不发送无依据的草稿', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json({
    choices: [{ message: { content: '按一般经验处理。' } }]
  }));
  const events = [];
  const result = await answerQuestion({
    user: admin, question: '旷工的处理', persist: false, onEvent: (event) => events.push(event)
  });
  assert.equal(request.mock.callCount(), 1);
  assert.equal(result.aiUsed, false);
  assert.match(result.answer, /遵照《公务员法》有关规定执行/);
  assert.doesNotMatch(JSON.stringify(events), /一般经验/);
});

test('有效引用后附加的无出处建议不会出现在流式回答中', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    choices: [{ message: { content: '遵照《公务员法》有关规定执行。【P1】建议扣除当月奖金。' } }]
  }));
  const events = [];
  const result = await answerQuestion({
    user: admin, question: '旷工的处理', persist: false, onEvent: (event) => events.push(event)
  });
  assert.doesNotMatch(result.answer, /扣除当月奖金/);
  assert.doesNotMatch(JSON.stringify(events), /扣除当月奖金/);
  assert.equal(result.citations[0].title, '机关考勤制度');
});
