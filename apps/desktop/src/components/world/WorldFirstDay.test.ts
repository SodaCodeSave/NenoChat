// @vitest-environment happy-dom
import { afterEach,beforeEach,expect,it } from 'vitest'
import { createApp, nextTick, reactive, type App } from 'vue'
import type { WorldMapView, WorldTransactionView } from '@nenochat/shared'
import WorldFirstDay from './WorldFirstDay.vue'
let app:App|undefined
let host:HTMLDivElement
let visited:string[]
function mount(userId='u') {
  host=document.createElement('div')
  document.body.append(host)
  const props=reactive({
    serverId:'s', userId, focusActorId:'friend',
    transactions:[] as Array<{kind:string;createdAt:number}>,
    map:{ world:{id:'w',ownerId:'u'}, locations:[{id:'home',name:'家'}],
      actors:[{id:'me',isSelf:true,kind:'user',locationId:'home',homeLocationId:'home'},
        {id:'friend',kind:'ai',name:'小林',locationId:'cafe',locationName:'咖啡店'}] },
    onVisit:(id:string)=>visited.push(id)
  })
  app=createApp({render(){return h(WorldFirstDay,props as unknown as {map:WorldMapView;serverId:string;userId:string;focusActorId:string;transactions:WorldTransactionView[];onVisit:(id:string)=>void})}})
  app.mount(host)
  return props
}
import { h } from 'vue'
function text(){ return host.textContent ?? '' }
function click(label:string){const b=[...host.querySelectorAll('button')].find(x=>x.textContent?.includes(label));expect(b).toBeTruthy();b!.click();return nextTick()}
function close(){app?.unmount();app=undefined;host?.remove()}
beforeEach(()=>{localStorage.clear();visited=[]})
afterEach(close)
it('lets the player opt in, locates without moving, and advances only after genuine state changes', async()=>{
  const p=mount()
  expect(visited).toEqual([])
  await click('开始第一天')
  expect(text()).toContain('1/3')
  await click('去见 TA')
  expect(visited).toEqual(['friend'])
  expect(text()).not.toContain('已完成，下一步')
  p.map.actors[0]!.locationId='cafe'
  await nextTick()
  await click('已完成，下一步')
  p.transactions.push({kind:'wage',createdAt:Date.now()})
  await nextTick()
  expect(text()).not.toContain('已完成，下一步')
  p.transactions.push({kind:'purchase',createdAt:Date.now()})
  await nextTick()
  await click('已完成，下一步')
  await click('稍后再说')
  close()
  mount()
  await click('继续第一天')
  expect(text()).toContain('3/3')
  await click('已完成，下一步')
  expect(text()).toContain('第一天到这里')
})
it('does not show or read progress as another owner',()=>{mount('other');expect(text()).toBe('')})
