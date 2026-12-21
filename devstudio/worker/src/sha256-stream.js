const K = new Uint32Array([
  0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
  0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
  0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
  0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
  0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
  0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
  0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
  0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
]);
const INITIAL = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
const rotr = (x,n) => (x >>> n) | (x << (32-n));

export class Sha256Stream {
  #state = new Uint32Array(INITIAL);
  #buffer = new Uint8Array(64);
  #buffered = 0;
  #length = 0n;
  #finished = false;

  update(input) {
    if (this.#finished) throw new Error("sha256_stream_already_finalized");
    if (!(input instanceof Uint8Array)) throw new TypeError("sha256_stream_input_must_be_uint8array");
    this.#length += BigInt(input.byteLength);
    let offset = 0;
    if (this.#buffered) {
      const take = Math.min(64-this.#buffered,input.byteLength);
      this.#buffer.set(input.subarray(0,take),this.#buffered);
      this.#buffered += take;
      offset += take;
      if (this.#buffered === 64) { this.#compress(this.#buffer); this.#buffered=0; }
    }
    while (offset+64 <= input.byteLength) {
      this.#compress(input.subarray(offset,offset+64));
      offset += 64;
    }
    if (offset < input.byteLength) {
      this.#buffer.set(input.subarray(offset),0);
      this.#buffered=input.byteLength-offset;
    }
    return this;
  }

  #compress(block) {
    const w = new Uint32Array(64);
    for (let i=0;i<16;i++) {
      const j=i*4;
      w[i]=((block[j]<<24)|(block[j+1]<<16)|(block[j+2]<<8)|block[j+3])>>>0;
    }
    for (let i=16;i<64;i++) {
      const a=w[i-15],b=w[i-2];
      const s0=rotr(a,7)^rotr(a,18)^(a>>>3);
      const s1=rotr(b,17)^rotr(b,19)^(b>>>10);
      w[i]=(w[i-16]+s0+w[i-7]+s1)>>>0;
    }
    let [a,b,c,d,e,f,g,h]=this.#state;
    for (let i=0;i<64;i++) {
      const s1=rotr(e,6)^rotr(e,11)^rotr(e,25);
      const ch=(e&f)^(~e&g);
      const t1=(h+s1+ch+K[i]+w[i])>>>0;
      const s0=rotr(a,2)^rotr(a,13)^rotr(a,22);
      const maj=(a&b)^(a&c)^(b&c);
      const t2=(s0+maj)>>>0;
      h=g;g=f;f=e;e=(d+t1)>>>0;d=c;c=b;b=a;a=(t1+t2)>>>0;
    }
    const v=[a,b,c,d,e,f,g,h];
    for(let i=0;i<8;i++) this.#state[i]=(this.#state[i]+v[i])>>>0;
  }

  digestHex() {
    if (this.#finished) throw new Error("sha256_stream_already_finalized");
    this.#finished=true;
    const bitLength=this.#length*8n;
    const tail=new Uint8Array(this.#buffered<56?64:128);
    tail.set(this.#buffer.subarray(0,this.#buffered));
    tail[this.#buffered]=0x80;
    for(let i=0;i<8;i++) tail[tail.length-1-i]=Number((bitLength>>BigInt(i*8))&0xffn);
    for(let offset=0;offset<tail.length;offset+=64) this.#compress(tail.subarray(offset,offset+64));
    tail.fill(0);
    return Array.from(this.#state,v=>v.toString(16).padStart(8,"0")).join("");
  }
}
