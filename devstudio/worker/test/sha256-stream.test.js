import test from "node:test";
import assert from "node:assert/strict";
import { Sha256Stream } from "../src/sha256-stream.js";

async function webCryptoHex(bytes) {
  const digest=await crypto.subtle.digest("SHA-256",bytes);
  return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
}

test("incremental SHA-256 matches standard empty and abc vectors",()=>{
  assert.equal(new Sha256Stream().digestHex(),
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert.equal(new Sha256Stream().update(new TextEncoder().encode("abc")).digestHex(),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("incremental SHA-256 preserves digest across arbitrary multipart boundaries",async()=>{
  const bytes=new Uint8Array(1024*1024+137);
  for(let i=0;i<bytes.length;i++) bytes[i]=(i*31+17)&255;
  const expected=await webCryptoHex(bytes);
  for(const stride of [1,7,55,56,63,64,65,4093,65536,100000]) {
    const hash=new Sha256Stream();
    for(let offset=0;offset<bytes.length;offset+=stride)
      hash.update(bytes.subarray(offset,Math.min(bytes.length,offset+stride)));
    assert.equal(hash.digestHex(),expected,"stride "+stride);
  }
});

test("incremental SHA-256 rejects invalid input and use after finalization",()=>{
  const hash=new Sha256Stream();
  assert.throws(()=>hash.update(new ArrayBuffer(4)),/sha256_stream_input/);
  hash.update(new Uint8Array([1,2,3]));
  hash.digestHex();
  assert.throws(()=>hash.update(new Uint8Array([4])),/already_finalized/);
  assert.throws(()=>hash.digestHex(),/already_finalized/);
});
