import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { requireAuth } from '../middleware/auth.js';
import type { AuthenticatedRequest } from '../types/auth.js';
import { resolveEcosystemUser } from '../services/user.service.js';
import { env } from '../config/env.js';
import { ApiError } from '../middleware/errors.js';

const router=Router(), uuid=z.string().uuid();
const username=z.string().trim().min(3).max(32).regex(/^[a-zA-Z0-9_.]+$/).transform(v=>v.replace(/^@/,''));
const createInput=z.object({title:z.string().trim().min(1).max(100),usernames:z.array(username).min(1).max(29)}).strict();
const messageInput=z.object({content:z.string().trim().min(1).max(4000)}).strict();
const membersInput=z.object({usernames:z.array(username).min(1).max(20)}).strict();
router.use(requireAuth);
const me=(req:AuthenticatedRequest)=>resolveEcosystemUser(req.auth!);


async function familyHomeRequest(req:AuthenticatedRequest,path:string) {
 const authorization=req.header('authorization');
 if(!authorization)throw new ApiError(401,'AUTH_REQUIRED','A signed-in MAX account is required.');
 const base=env.MAX_HOME_API_URL.replace(/\/$/,'')+'/';
 let response:Response;
 try{response=await fetch(new URL(path.replace(/^\//,''),base),{headers:{Authorization:authorization,Accept:'application/json'},cache:'no-store',signal:AbortSignal.timeout(6000)});}
 catch{throw new ApiError(503,'MAX_HOME_UNAVAILABLE','MAX Home is temporarily unavailable.');}
 const payload=await response.json().catch(()=>({})) as any;
 if(!response.ok)throw new ApiError(response.status===401?401:response.status===403?403:response.status===404?404:502,payload?.error?.code||'MAX_HOME_REQUEST_FAILED',payload?.error?.message||'MAX Home could not verify this household.');
 return payload?.data??payload;
}

async function ensureFamilyGroup(req:AuthenticatedRequest,homeId:string) {
 const status=await familyHomeRequest(req,`family/homes/${encodeURIComponent(homeId)}/group-chat`);
 if(status.enabled!==true||status.eligible!==true)throw new ApiError(404,'FAMILY_GROUP_CHAT_NOT_ACTIVE','Family Group Chat has not been activated for this household.');
 const family=await familyHomeRequest(req,`family/homes/${encodeURIComponent(homeId)}`);
 const members=Array.isArray(family.members)?family.members:[];
 if(members.length<2)throw new ApiError(404,'FAMILY_GROUP_CHAT_NOT_ELIGIBLE','This household does not currently have enough family members.');
 const self=await me(req);
 const selfMember=members.find((item:any)=>item?.user_id===req.auth!.subject);
 if(!selfMember)throw new ApiError(403,'FAMILY_MEMBERSHIP_REQUIRED','Only current members of this MAX Home can access its family conversation.');
 const owner=members.find((item:any)=>item?.role==='owner');
 if(!owner||typeof owner.user_id!=='string')throw new ApiError(409,'FAMILY_MANAGER_MISSING','A Family Manager could not be verified for this household.');
 const resolved=await Promise.all(members.map(async(item:any)=>{
  if(typeof item?.user_id!=='string'||!uuid.safeParse(item.user_id).success)throw new ApiError(502,'MAX_HOME_INVALID_MEMBER','MAX Home returned an invalid family member.');
  const user=await prisma.ecosystemUser.upsert({
   where:{authSubject:item.user_id},
   create:{authSubject:item.user_id,displayName:typeof item.displayName==='string'?item.displayName:typeof item.username==='string'?item.username:null,avatarUrl:typeof item.avatarUrl==='string'?item.avatarUrl:null},
   update:{displayName:typeof item.displayName==='string'?item.displayName:typeof item.username==='string'?item.username:undefined,avatarUrl:typeof item.avatarUrl==='string'?item.avatarUrl:undefined}
  });
  return {userId:user.id,role:item.role==='owner'?'OWNER':'MEMBER'};
 }));
 const ownerId=resolved.find(item=>item.role==='OWNER')?.userId;
 if(!ownerId)throw new ApiError(409,'FAMILY_MANAGER_MISSING','The Family Manager account could not be resolved.');
 const title=(typeof family.familyName==='string'&&family.familyName.trim()?family.familyName.trim():'Family')+' Group Chat';
 const created=await prisma.$queryRawUnsafe<Array<{id:string}>>(
  `INSERT INTO max_backend.group_chats(title,created_by,group_type,family_home_id)
   VALUES($1,$2::uuid,'FAMILY',$3::uuid)
   ON CONFLICT(family_home_id) WHERE family_home_id IS NOT NULL
   DO UPDATE SET title=EXCLUDED.title,updated_at=now(),archived_at=NULL
   RETURNING id`,
  title,ownerId,homeId
 );
 const groupId=created[0]?.id;
 if(!groupId)throw new ApiError(500,'FAMILY_GROUP_CHAT_SYNC_FAILED','The family conversation could not be prepared.');
 const active=await prisma.$queryRawUnsafe<Array<{userId:string}>>(
  'SELECT user_id AS "userId" FROM max_backend.group_chat_members WHERE group_chat_id=$1::uuid AND left_at IS NULL',groupId
 );
 const activeIds=new Set(resolved.map(item=>item.userId));
 for(const item of active)if(!activeIds.has(item.userId))await prisma.$executeRawUnsafe(
  'UPDATE max_backend.group_chat_members SET left_at=now() WHERE group_chat_id=$1::uuid AND user_id=$2::uuid AND left_at IS NULL',groupId,item.userId
 );
 for(const item of resolved)await prisma.$executeRawUnsafe(
  `INSERT INTO max_backend.group_chat_members(group_chat_id,user_id,role) VALUES($1::uuid,$2::uuid,$3)
   ON CONFLICT(group_chat_id,user_id) DO UPDATE SET role=EXCLUDED.role,left_at=NULL,
   joined_at=CASE WHEN max_backend.group_chat_members.left_at IS NULL THEN max_backend.group_chat_members.joined_at ELSE now() END`,
  groupId,item.userId,item.role
 );
 const memberProfiles=await prisma.$queryRawUnsafe<Array<Record<string,unknown>>>(`SELECT u.id,u.display_name AS "displayName",u.avatar_url AS "avatarUrl",m.role
  FROM max_backend.group_chat_members m JOIN max_backend.ecosystem_users u ON u.id=m.user_id
  WHERE m.group_chat_id=$1::uuid AND m.left_at IS NULL ORDER BY m.joined_at`,groupId);
 return {groupId,self,homeId,title,memberCount:resolved.length,members:memberProfiles};
}

async function member(groupId:string,userId:string){
 const rows=await prisma.$queryRawUnsafe<Array<{role:string}>>('SELECT role FROM max_backend.group_chat_members WHERE group_chat_id=$1::uuid AND user_id=$2::uuid AND left_at IS NULL',groupId,userId);
 if(!rows.length)throw new ApiError(404,'GROUP_CHAT_NOT_FOUND','Group chat not found.');
 return rows[0]!;
}
async function lookup(actor:string,name:string){
 if(!env.MAX_AUTH_SERVICE_TOKEN)throw new ApiError(503,'MAX_AUTH_SERVICE_UNAVAILABLE','MAX username lookup is not configured.');
 const path='users/'+encodeURIComponent(actor)+'/lookup/username/'+encodeURIComponent(name);
 const response=await fetch(new URL(path,env.MAX_AUTH_INTERNAL_URL.replace(/\/$/,'')+'/'),{headers:{'X-MAX-Auth-Service-Token':env.MAX_AUTH_SERVICE_TOKEN,'X-MAX-User-Id':actor,Accept:'application/json'},cache:'no-store',signal:AbortSignal.timeout(5000)});
 const payload=await response.json().catch(()=>({})) as any;
 if(response.status===404)throw new ApiError(404,'MAX_ACCOUNT_NOT_FOUND','MAX account @'+name+' could not be found.');
 if(!response.ok)throw new ApiError(502,'MAX_AUTH_LOOKUP_FAILED','MAX username lookup is temporarily unavailable.');
 const p=payload?.data?.user??payload?.user??{};
 if(typeof p.id!=='string'||!uuid.safeParse(p.id).success)throw new ApiError(502,'MAX_AUTH_INVALID_PROFILE','MAX Auth returned an invalid account profile.');
 const user=await prisma.ecosystemUser.upsert({where:{authSubject:p.id},create:{authSubject:p.id,displayName:typeof p.displayName==='string'?p.displayName:typeof p.name==='string'?p.name:name,avatarUrl:typeof p.avatarUrl==='string'?p.avatarUrl:typeof p.picture==='string'?p.picture:null},update:{displayName:typeof p.displayName==='string'?p.displayName:typeof p.name==='string'?p.name:name,avatarUrl:typeof p.avatarUrl==='string'?p.avatarUrl:typeof p.picture==='string'?p.picture:null}});
 return {id:user.id,username:name,displayName:user.displayName,avatarUrl:user.avatarUrl};
}
async function resolveInvitees(req:AuthenticatedRequest,names:string[],selfId:string){
 const found=await Promise.all([...new Set(names.map(n=>n.toLowerCase()))].map(n=>lookup(req.auth!.subject,n)));
 if(found.some(u=>u.id===selfId))throw new ApiError(400,'CANNOT_INVITE_SELF','You cannot invite yourself to a group.');
 return found;
}

router.get('/family',async(req:AuthenticatedRequest,res,next)=>{try{
 const homesPayload=await familyHomeRequest(req,'homes');
 const homes=Array.isArray(homesPayload?.homes)?homesPayload.homes:[];
 const result=[];
 for(const home of homes.slice(0,20)){
  if(typeof home?.id!=='string'||!uuid.safeParse(home.id).success)continue;
  try{
   const group=await ensureFamilyGroup(req,home.id);
   result.push({id:group.groupId,homeId:home.id,title:group.title,memberCount:group.memberCount,groupType:'FAMILY'});
  }catch(error){if(!(error instanceof ApiError)||![403,404].includes(error.status))throw error;}
 }
 res.setHeader('Cache-Control','no-store');res.json({data:result});
}catch(e){next(e);}});
router.get('/family/:homeId',async(req:AuthenticatedRequest,res,next)=>{try{
 const homeId=uuid.parse(req.params.homeId),group=await ensureFamilyGroup(req,homeId);
 const details=await prisma.$queryRawUnsafe<Array<Record<string,unknown>>>(`SELECT g.id,g.title,g.created_at AS "createdAt",g.updated_at AS "updatedAt",
 (SELECT json_agg(json_build_object('id',u.id,'displayName',u.display_name,'avatarUrl',u.avatar_url,'role',m.role,'joinedAt',m.joined_at) ORDER BY m.joined_at)
 FROM max_backend.group_chat_members m JOIN max_backend.ecosystem_users u ON u.id=m.user_id WHERE m.group_chat_id=g.id AND m.left_at IS NULL) AS members
 FROM max_backend.group_chats g WHERE g.id=$1::uuid AND g.group_type='FAMILY'`,group.groupId);
 res.setHeader('Cache-Control','no-store');res.json({data:{...details[0],homeId,groupType:'FAMILY'}});
}catch(e){next(e);}});
router.get('/family/:homeId/messages',async(req:AuthenticatedRequest,res,next)=>{try{
 const homeId=uuid.parse(req.params.homeId),group=await ensureFamilyGroup(req,homeId);
 const cursor=req.query.before?new Date(String(req.query.before)):null;
 if(cursor&&Number.isNaN(cursor.getTime()))throw new ApiError(400,'INVALID_CURSOR','The message cursor is invalid.');
 const limit=Math.min(100,Math.max(1,Number(req.query.limit)||50));
 const rows=await prisma.$queryRawUnsafe<Array<Record<string,unknown>>>(`SELECT m.id,m.content,m.created_at AS "createdAt",m.sender_user_id AS "senderUserId",u.display_name AS "senderDisplayName",u.avatar_url AS "senderAvatarUrl"
 FROM max_backend.group_chat_messages m JOIN max_backend.ecosystem_users u ON u.id=m.sender_user_id
 WHERE m.group_chat_id=$1::uuid AND ($2::timestamptz IS NULL OR m.created_at<$2) ORDER BY m.created_at DESC LIMIT $3`,group.groupId,cursor,limit);
 res.setHeader('Cache-Control','no-store');res.json({data:rows.reverse()});
}catch(e){next(e);}});
router.post('/family/:homeId/messages',async(req:AuthenticatedRequest,res,next)=>{try{
 const input=messageInput.parse(req.body),homeId=uuid.parse(req.params.homeId),group=await ensureFamilyGroup(req,homeId);
 const rows=await prisma.$queryRawUnsafe<Array<Record<string,unknown>>>(`INSERT INTO max_backend.group_chat_messages(group_chat_id,sender_user_id,content) VALUES($1::uuid,$2::uuid,$3) RETURNING id,content,created_at AS "createdAt",sender_user_id AS "senderUserId"`,group.groupId,group.self.id,input.content);
 await prisma.$executeRawUnsafe('UPDATE max_backend.group_chats SET updated_at=now() WHERE id=$1::uuid',group.groupId);
 res.status(201).json({data:rows[0]});
}catch(e){next(e);}});

router.get('/users/search',async(req:AuthenticatedRequest,res,next)=>{try{
 const self=await me(req),query=String(req.query.q||'').trim();
 if(!/^[a-zA-Z0-9_.]{2,32}$/.test(query))throw new ApiError(400,'INVALID_USERNAME_QUERY','Enter at least two valid username characters.');
 if(!env.MAX_AUTH_SERVICE_TOKEN)throw new ApiError(503,'MAX_AUTH_SERVICE_UNAVAILABLE','MAX username search is not configured.');
 const path='users/'+encodeURIComponent(req.auth!.subject)+'/search/username?q='+encodeURIComponent(query);
 const response=await fetch(new URL(path,env.MAX_AUTH_INTERNAL_URL.replace(/\/+$/,'')+'/'),{headers:{'X-MAX-Auth-Service-Token':env.MAX_AUTH_SERVICE_TOKEN,'X-MAX-User-Id':req.auth!.subject,Accept:'application/json'},cache:'no-store',signal:AbortSignal.timeout(5000)});
 const payload=await response.json().catch(()=>({})) as any;
 if(!response.ok)throw new ApiError(response.status===400?400:502,payload?.error?.code||'MAX_AUTH_SEARCH_FAILED',payload?.error?.message||'MAX username search is temporarily unavailable.');
 const users=Array.isArray(payload?.data?.users)?payload.data.users:[];
 const valid=users.filter((p:any)=>typeof p?.id==='string'&&uuid.safeParse(p.id).success&&typeof p?.username==='string');
 const mapped=await Promise.all(valid.map(async(p:any)=>{
  const user=await prisma.ecosystemUser.upsert({where:{authSubject:p.id},create:{authSubject:p.id,displayName:typeof p.displayName==='string'?p.displayName:p.username,avatarUrl:typeof p.avatarUrl==='string'?p.avatarUrl:null},update:{displayName:typeof p.displayName==='string'?p.displayName:p.username,avatarUrl:typeof p.avatarUrl==='string'?p.avatarUrl:null}});
  return {id:user.id,username:p.username,displayName:user.displayName,avatarUrl:user.avatarUrl};
 }));
 res.setHeader('Cache-Control','no-store');res.json({data:{users:mapped.filter((u:any)=>u.id!==self.id)}});
}catch(e){next(e);}});
router.get('/users/lookup',async(req:AuthenticatedRequest,res,next)=>{try{
 const self=await me(req),name=username.parse(req.query.username),u=await lookup(req.auth!.subject,name);
 if(u.id===self.id)throw new ApiError(400,'CANNOT_INVITE_SELF','You cannot invite yourself to a group.');
 res.setHeader('Cache-Control','no-store');res.json({data:u});
}catch(e){next(e);}});
router.get('/',async(req:AuthenticatedRequest,res,next)=>{try{
 const self=await me(req);
 const rows=await prisma.$queryRawUnsafe<Array<Record<string,unknown>>>(`SELECT g.id,g.title,g.created_at AS "createdAt",g.updated_at AS "updatedAt",
 (SELECT count(*)::int FROM max_backend.group_chat_members x WHERE x.group_chat_id=g.id AND x.left_at IS NULL) AS "memberCount",
 (SELECT json_agg(json_build_object('id',u.id,'displayName',u.display_name,'avatarUrl',u.avatar_url,'role',m.role) ORDER BY m.joined_at)
  FROM max_backend.group_chat_members m JOIN max_backend.ecosystem_users u ON u.id=m.user_id
  WHERE m.group_chat_id=g.id AND m.left_at IS NULL) AS members,
 (SELECT json_build_object('content',m.content,'createdAt',m.created_at,'senderUserId',m.sender_user_id) FROM max_backend.group_chat_messages m WHERE m.group_chat_id=g.id ORDER BY m.created_at DESC LIMIT 1) AS "lastMessage"
 FROM max_backend.group_chats g JOIN max_backend.group_chat_members mine ON mine.group_chat_id=g.id AND mine.user_id=$1::uuid AND mine.left_at IS NULL
 WHERE g.archived_at IS NULL AND g.group_type='USER' ORDER BY g.updated_at DESC LIMIT 100`,self.id);
 res.setHeader('Cache-Control','no-store');res.json({data:rows});
}catch(e){next(e);}});
router.post('/',async(req:AuthenticatedRequest,res,next)=>{try{
 const input=createInput.parse(req.body),self=await me(req),invitees=await resolveInvitees(req,input.usernames,self.id);
 const rows=await prisma.$transaction(async tx=>{
  const g=await tx.$queryRawUnsafe<Array<{id:string}>>('INSERT INTO max_backend.group_chats(title,created_by) VALUES($1,$2::uuid) RETURNING id',input.title,self.id);
  const created=g[0]; if(!created)throw new ApiError(500,'GROUP_CREATE_FAILED','The group could not be created.'); const id=created.id;
  await tx.$executeRawUnsafe("INSERT INTO max_backend.group_chat_members(group_chat_id,user_id,role) VALUES($1::uuid,$2::uuid,'OWNER')",id,self.id);
  for(const u of invitees)await tx.$executeRawUnsafe("INSERT INTO max_backend.group_chat_members(group_chat_id,user_id,role) VALUES($1::uuid,$2::uuid,'MEMBER') ON CONFLICT(group_chat_id,user_id) DO NOTHING",id,u.id);
  return id;
 });
 res.status(201).json({data:{id:rows,title:input.title,memberCount:invitees.length+1}});
}catch(e){next(e);}});
router.get('/:id',async(req:AuthenticatedRequest,res,next)=>{try{
 const self=await me(req),id=uuid.parse(req.params.id);await member(id,self.id);
 const rows=await prisma.$queryRawUnsafe<Array<Record<string,unknown>>>(`SELECT g.id,g.title,g.created_at AS "createdAt",g.updated_at AS "updatedAt",
 (SELECT json_agg(json_build_object('id',u.id,'displayName',u.display_name,'avatarUrl',u.avatar_url,'role',m.role,'joinedAt',m.joined_at) ORDER BY m.joined_at)
 FROM max_backend.group_chat_members m JOIN max_backend.ecosystem_users u ON u.id=m.user_id WHERE m.group_chat_id=g.id AND m.left_at IS NULL) AS members
 FROM max_backend.group_chats g WHERE g.id=$1::uuid AND g.archived_at IS NULL`,id);
 if(!rows.length)throw new ApiError(404,'GROUP_CHAT_NOT_FOUND','Group chat not found.');
 res.setHeader('Cache-Control','no-store');res.json({data:rows[0]});
}catch(e){next(e);}});
router.get('/:id/messages',async(req:AuthenticatedRequest,res,next)=>{try{
 const self=await me(req),id=uuid.parse(req.params.id);await member(id,self.id);
 const cursor=req.query.before?new Date(String(req.query.before)):null;
 if(cursor&&Number.isNaN(cursor.getTime()))throw new ApiError(400,'INVALID_CURSOR','The message cursor is invalid.');
 const limit=Math.min(100,Math.max(1,Number(req.query.limit)||50));
 const rows=await prisma.$queryRawUnsafe<Array<Record<string,unknown>>>(`SELECT m.id,m.content,m.created_at AS "createdAt",m.sender_user_id AS "senderUserId",u.display_name AS "senderDisplayName",u.avatar_url AS "senderAvatarUrl"
 FROM max_backend.group_chat_messages m JOIN max_backend.ecosystem_users u ON u.id=m.sender_user_id
 WHERE m.group_chat_id=$1::uuid AND ($2::timestamptz IS NULL OR m.created_at<$2) ORDER BY m.created_at DESC LIMIT $3`,id,cursor,limit);
 res.setHeader('Cache-Control','no-store');res.json({data:rows.reverse()});
}catch(e){next(e);}});
router.post('/:id/messages',async(req:AuthenticatedRequest,res,next)=>{try{
 const input=messageInput.parse(req.body),self=await me(req),id=uuid.parse(req.params.id);await member(id,self.id);
 const rows=await prisma.$queryRawUnsafe<Array<Record<string,unknown>>>(`INSERT INTO max_backend.group_chat_messages(group_chat_id,sender_user_id,content) VALUES($1::uuid,$2::uuid,$3) RETURNING id,content,created_at AS "createdAt",sender_user_id AS "senderUserId"`,id,self.id,input.content);
 await prisma.$executeRawUnsafe('UPDATE max_backend.group_chats SET updated_at=now() WHERE id=$1::uuid',id);
 res.status(201).json({data:rows[0]});
}catch(e){next(e);}});
router.post('/:id/members',async(req:AuthenticatedRequest,res,next)=>{try{
 const input=membersInput.parse(req.body),self=await me(req),id=uuid.parse(req.params.id),role=await member(id,self.id);
 if(role.role!=='OWNER')throw new ApiError(403,'GROUP_OWNER_REQUIRED','Only the group creator can invite more members.');
 const groupType=await prisma.$queryRawUnsafe<Array<{groupType:string}>>('SELECT group_type AS "groupType" FROM max_backend.group_chats WHERE id=$1::uuid',id);
 if(groupType[0]?.groupType==='FAMILY')throw new ApiError(403,'FAMILY_MEMBERSHIP_MANAGED_BY_HOME','Family group membership is managed by MAX Home.');
 const invitees=await resolveInvitees(req,input.usernames,self.id);
 for(const u of invitees)await prisma.$executeRawUnsafe("INSERT INTO max_backend.group_chat_members(group_chat_id,user_id,role) VALUES($1::uuid,$2::uuid,'MEMBER') ON CONFLICT(group_chat_id,user_id) DO UPDATE SET left_at=NULL,joined_at=now()",id,u.id);
 res.status(201).json({data:{added:invitees.length}});
}catch(e){next(e);}});
router.delete('/:id/members/me',async(req:AuthenticatedRequest,res,next)=>{try{
 const self=await me(req),id=uuid.parse(req.params.id),role=await member(id,self.id);
 if(role.role==='OWNER'){
  const nextOwner=await prisma.$queryRawUnsafe<Array<{userId:string}>>('SELECT user_id AS "userId" FROM max_backend.group_chat_members WHERE group_chat_id=$1::uuid AND user_id<>$2::uuid AND left_at IS NULL ORDER BY joined_at LIMIT 1',id,self.id);
  if(nextOwner.length)await prisma.$executeRawUnsafe("UPDATE max_backend.group_chat_members SET role='OWNER' WHERE group_chat_id=$1::uuid AND user_id=$2::uuid",id,nextOwner[0]!.userId);
  else await prisma.$executeRawUnsafe('UPDATE max_backend.group_chats SET archived_at=now() WHERE id=$1::uuid',id);
 }
 await prisma.$executeRawUnsafe('UPDATE max_backend.group_chat_members SET left_at=now() WHERE group_chat_id=$1::uuid AND user_id=$2::uuid AND left_at IS NULL',id,self.id);
 res.status(204).send();
}catch(e){next(e);}});
export {router as groupChatsRouter};
