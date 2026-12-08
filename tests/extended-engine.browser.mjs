import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { launchTestBrowser } from './browser-support.mjs'
let browser,url
before(async()=>{({browser,url}=await launchTestBrowser())})
after(async()=>{await browser?.close()})
test('time and calendar extensions mount and destroy without replacing host contents',async()=>{
 const page=await browser.newPage({timezoneId:'UTC'})
 try{
  await page.goto(url)
  const result=await page.evaluate(async()=>{
    const {TimePicker,CalendarDatePicker}=await import('./dist/index.js')
    const host=document.createElement('div');const keep=document.createElement('span');host.append(keep);document.body.append(host)
    const time=new TimePicker(host,{inline:true,value:'09:31',minuteStep:15})
    const initial=time.value;time.setValue('10:15');const updated=time.value
    time.destroy()
    const calendar=new CalendarDatePicker(host,{inline:true,mode:'range',months:2,value:{start:new Date(2026,6,10),end:new Date(2026,6,20)}})
    const range=[calendar.value.start.getDate(),calendar.value.end.getDate()]
    calendar.destroy()
    const preserved=host.children.length===1&&host.firstChild===keep
    host.remove();return {initial,updated,range,preserved}
  })
  assert.deepEqual(result,{initial:'09:30',updated:'10:15',range:[10,20],preserved:true})
 }finally{await page.close()}
})

test('two-month calendars keep intrinsic width and hide the second month in narrow containers',async()=>{
 const page=await browser.newPage({viewport:{width:1000,height:800},timezoneId:'UTC'})
 try{
  await page.goto(url)
  const result=await page.evaluate(async()=>{
    const {CalendarDatePicker}=await import('./dist/index.js')
    const host=document.createElement('div');host.style.display='inline-block';document.body.append(host)
    const calendar=new CalendarDatePicker(host,{inline:true,mode:'range',months:2,value:{start:new Date(2026,6,10),end:null}})
    const second=host.querySelector('.sdp-calendar__grid--next')
    const intrinsic=calendar.element.getBoundingClientRect().width
    const layout=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
    host.style.width='620px';await layout();const wide=getComputedStyle(second).display!=='none'
    host.style.width='280px';await layout();const narrow=getComputedStyle(second).display==='none'
    calendar.destroy();host.remove();return {intrinsic,wide,narrow}
  })
  assert.ok(result.intrinsic>100)
  assert.equal(result.wide,true)
  assert.equal(result.narrow,true)
 }finally{await page.close()}
})
