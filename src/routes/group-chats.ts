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

async function member(groupId:string,userId:string){
 const rows=await prisma.$queryRawUnsafe<Array<{role:string}>>('SELECT role FROM max_backend.group_chat_members WHERE group_chat_id=$1 AND user_id=$2 AND left_at IS NULL',groupId,userId);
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
router.get('/users/lookup',async(req:AuthenticatedRequest,res,next)=>{try{
 const self=await me(req),name=username.parse(req.query.username),u=await lookup(req.auth!.subject,name);
 if(u.id===self.id)throw new ApiError(400,'CANNOT_INVITE_SELF','You cannot invite yourself to a group.');
 res.setHeader('Cache-Control','no-store');res.json({data:u});
}catch(e){next(e);}});
router.get('/',async(req:AuthenticatedRequest,res,next)=>{try{
 const self=await me(req);
 const rows=await prisma.$queryRawUnsafe<Array<Record<string,unknown>>>(`SELECT g.id,g.title,g.created_at AS "createdAt",g.updated_at AS "updatedAt",
 (SELECT count(*)::int FROM max_backend.group_chat_members x WHERE x.group_chat_id=g.id AND x.left_at IS NULL) AS "memberCount",
 (SELECT json_build_object('content',m.content,'createdAt',m.created_at,'senderUserId',m.sender_user_id) FROM max_backend.group_chat_messages m WHERE m.group_chat_id=g.id ORDER BY m.created_at DESC LIMIT 1) AS "lastMessage"
 FROM max_backend.group_chats g JOIN max_backend.group_chat_members mine ON mine.group_chat_id=g.id AND mine.user_id=$1 AND mine.left_at IS NULL
 WHERE g.archived_at IS NULL ORDER BY g.updated_at DESC LIMIT 100`,self.id);
 res.setHeader('Cache-Control','no-store');res.json({data:rows});
}catch(e){next(e);}});
router.post('/',async(req:AuthenticatedRequest,res,next)=>{try{
 const input=createInput.parse(req.body),self=await me(req),invitees=await resolveInvitees(req,input.usernames,self.id);
 const rows=await prisma.$transaction(async tx=>{
  const g=await tx.$queryRawUnsafe<Array<{id:string}>>('INSERT INTO max_backend.group_chats(title,created_by) VALUES($1,$2) RETURNING id',input.title,self.id);
  const created=g[0]; if(!created)throw new ApiError(500,'GROUP_CREATE_FAILED','The group could not be created.'); const id=created.id;
  await tx.$executeRawUnsafe("INSERT INTO max_backend.group_chat_members(group_chat_id,user_id,role) VALUES($1,$2,'OWNER')",id,self.id);
  for(const u of invitees)await tx.$executeRawUnsafe("INSERT INTO max_backend.group_chat_members(group_chat_id,user_id,role) VALUES($1,$2,'MEMBER') ON CONFLICT(group_chat_id,user_id) DO NOTHING",id,u.id);
  return id;
 });
 res.status(201).json({data:{id:rows,title:input.title,memberCount:invitees.length+1}});
}catch(e){next(e);}});
router.get('/:id',async(req:AuthenticatedRequest,res,next)=>{try{
 const self=await me(req),id=uuid.parse(req.params.id);await member(id,self.id);
 const rows=await prisma.$queryRawUnsafe<Array<Record<string,unknown>>>(`SELECT g.id,g.title,g.created_at AS "createdAt",g.updated_at AS "updatedAt",
 (SELECT json_agg(json_build_object('id',u.id,'displayName',u.display_name,'avatarUrl',u.avatar_url,'role',m.role,'joinedAt',m.joined_at) ORDER BY m.joined_at)
 FROM max_backend.group_chat_members m JOIN max_backend.ecosystem_users u ON u.id=m.user_id WHERE m.group_chat_id=g.id AND m.left_at IS NULL) AS members
 FROM max_backend.group_chats g WHERE g.id=$1 AND g.archived_at IS NULL`,id);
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
 WHERE m.group_chat_id=$1 AND ($2::timestamptz IS NULL OR m.created_at<$2) ORDER BY m.created_at DESC LIMIT $3`,id,cursor,limit);
 res.setHeader('Cache-Control','no-store');res.json({data:rows.reverse()});
}catch(e){next(e);}});
router.post('/:id/messages',async(req:AuthenticatedRequest,res,next)=>{try{
 const input=messageInput.parse(req.body),self=await me(req),id=uuid.parse(req.params.id);await member(id,self.id);
 const rows=await prisma.$queryRawUnsafe<Array<Record<string,unknown>>>(`INSERT INTO max_backend.group_chat_messages(group_chat_id,sender_user_id,content) VALUES($1,$2,$3) RETURNING id,content,created_at AS "createdAt",sender_user_id AS "senderUserId"`,id,self.id,input.content);
 await prisma.$executeRawUnsafe('UPDATE max_backend.group_chats SET updated_at=now() WHERE id=$1',id);
 res.status(201).json({data:rows[0]});
}catch(e){next(e);}});
router.post('/:id/members',async(req:AuthenticatedRequest,res,next)=>{try{
 const input=membersInput.parse(req.body),self=await me(req),id=uuid.parse(req.params.id),role=await member(id,self.id);
 if(role.role!=='OWNER')throw new ApiError(403,'GROUP_OWNER_REQUIRED','Only the group creator can invite more members.');
 const invitees=await resolveInvitees(req,input.usernames,self.id);
 for(const u of invitees)await prisma.$executeRawUnsafe("INSERT INTO max_backend.group_chat_members(group_chat_id,user_id,role) VALUES($1,$2,'MEMBER') ON CONFLICT(group_chat_id,user_id) DO UPDATE SET left_at=NULL,joined_at=now()",id,u.id);
 res.status(201).json({data:{added:invitees.length}});
}catch(e){next(e);}});
router.delete('/:id/members/me',async(req:AuthenticatedRequest,res,next)=>{try{
 const self=await me(req),id=uuid.parse(req.params.id),role=await member(id,self.id);
 if(role.role==='OWNER'){
  const nextOwner=await prisma.$queryRawUnsafe<Array<{userId:string}>>('SELECT user_id AS "userId" FROM max_backend.group_chat_members WHERE group_chat_id=$1 AND user_id<>$2 AND left_at IS NULL ORDER BY joined_at LIMIT 1',id,self.id);
  if(nextOwner.length)await prisma.$executeRawUnsafe("UPDATE max_backend.group_chat_members SET role='OWNER' WHERE group_chat_id=$1 AND user_id=$2",id,nextOwner[0]!.userId);
  else await prisma.$executeRawUnsafe('UPDATE max_backend.group_chats SET archived_at=now() WHERE id=$1',id);
 }
 await prisma.$executeRawUnsafe('UPDATE max_backend.group_chat_members SET left_at=now() WHERE group_chat_id=$1 AND user_id=$2 AND left_at IS NULL',id,self.id);
 res.status(204).send();
}catch(e){next(e);}});
export {router as groupChatsRouter};
