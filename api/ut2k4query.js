import dgram from "dgram";
import { failIcon, embedColor, responseTimeout, serverInfoInterval, autoQueryInterval, udpPort, bLabelAsTAM } from "../config.js";
import ServerResponse  from "./serverresponse.js";
import { getIpFromAddress } from "./generic.js";
import { EmbedBuilder } from "discord.js";

export default class UT2k4Query{

    constructor(discordClient, servers, channels){

        this.createServer();

        this.packets = [
            '\x80\x00\x00\x00', //basic info
            '\x80\x00\x00\x01', //server info
            '\x80\x00\x00\x02', //player info
            '\x80\x00\x00\x03', //server info and player info
        ];

        this.lastPingInterval = null;
        this.lastAutoInterval = null;

        this.servers = servers;
        this.channels = channels;

        this.responses = [];

        this.tickLoop = null;
        this.tick();

        this.discordClient = discordClient;

    }

    tick(){

        this.tickLoop = setInterval(() =>{

            const now = Math.floor(Date.now() * 0.001);
            
            let newResponses = [];

            for(let i = 0; i < this.responses.length; i++){

                if(now - this.responses[i].timeStamp > responseTimeout){

                    if(!this.responses[i].bGotAllData){

                        const r = this.responses[i];

                        if(r.type == "full" && r.bGotBasic && (r.data.currentPlayers === 0 || r.playerPacketsReceived >= 1)){
                            r.complete(EmbedBuilder, embedColor);
                        }else if(r.type == "full" && r.channel !== null && !r.bAuto){
                            r.channel.send(`${failIcon} Server **${r.ip}:${r.port}** has Timed Out :timer:.`);
                        }
                    }

                   // this.responses[i] = null;
                    continue;
                }       

                newResponses.push(this.responses[i]);
            }
            
            this.responses = null;
            this.responses = newResponses;
            
            if(this.lastPingInterval === null || now - this.lastPingInterval >= serverInfoInterval){
                this.pingInterval();
            }

            if(this.lastAutoInterval === null || now - this.lastAutoInterval >= autoQueryInterval){
                this.autoQueryInterval();
            }

        }, 1000);
    }

    getBasicCount(){

        let total = 0;

        for(let i = 0; i < this.responses.length; i++){

            if(this.responses[i].type == 'basic'){
                total++;
            }
        }

        return total;
    }

    pingInterval(){

      
        if(this.getBasicCount() <= 0){

            const servers = this.servers.getAllIpPorts();

            for(let i = 0; i < servers.length; i++){

                this.getServerBasic(servers[i].ip, servers[i].port);
            }

            this.lastPingInterval = Math.floor(Date.now() * 0.001);
        }

    }

    async getServerBasic(ip, port){

        try{

        
            const address = await getIpFromAddress(ip);

            if(address === null) throw new Error(`Could not lookup address`);

            this.responses.push(new ServerResponse(address, port, "basic", null, ip, false, this.servers));
            this.sendPacket(0, address, port);


        }catch(err){
            console.trace(err);
        }

       
    }

    async getFullServer(ip, port, channel, bAuto){

        try{

            if(bAuto === undefined){
                bAuto = false;
            }

            const address = await getIpFromAddress(ip);

            if(address === null) throw new Error(`Could not lookup address`);

            this.responses.push(new ServerResponse(address, port, "full", channel, ip, bAuto, this.servers));
            this.sendPacket(0, address, port);
            this.sendPacket(2, address, port);
   

        }catch(err){
            console.trace(err);
        }
    }

    createServer(){

        this.server = dgram.createSocket("udp4");

        this.server.on('listening', () =>{

            console.log(`UT2k4Query is listening on port ${udpPort}`);

        });

        this.server.on('error', (err) =>{

            console.log(err);

        });

        this.server.on('message', (message, rinfo) =>{

            try{
                this.parsePacket(message, rinfo);
            }catch(err){
                console.trace(err);
            }

        });


        this.server.bind(udpPort);
    }


    sendPacket(packetType, ip, port){

        port = port + 1;

        this.server.send(this.packets[packetType], port, ip, (err) =>{

            if(err) console.trace(err);
        });
        
    }

    parsePacket(data, rinfo){

        if(!Buffer.isBuffer(data) || data.length < 5) return;

        const byteOffset = 4;

        const packetType = data[4];

        if(packetType === 0){ 
            this.parseBasicInfo(byteOffset, data, rinfo);
        }else if(packetType === 1){
            this.parseServerInfo(byteOffset, data, rinfo);
        }else if(packetType === 2){
            this.parsePlayerInfo(byteOffset, data, rinfo);
        }else{
             console.log(`Unknown packet type`);
        }


    }

    removeColorData(byteOffset, data){

        if(byteOffset >= data.length){
            return {"string": "", "removedBytes": 0};
        }

        const b0 = data[byteOffset];
        const bUnicode = (b0 & 0x80) !== 0;
        let len = b0 & 0x3F;
        let pos = byteOffset + 1;
        let shift = 6;

        if((b0 & 0x40) !== 0){
            while(pos < data.length){
                const bn = data[pos++];
                len |= (bn & 0x7F) << shift;
                shift += 7;
                if((bn & 0x80) === 0){
                    break;
                }
            }
        }

        if(len === 0){
            return {"string": "", "removedBytes": pos - byteOffset};
        }

        let output = "";

        if(bUnicode){

            const end = Math.min(pos + len * 2, data.length);

            for(let i = pos; i + 1 < end; i += 2){

                const code = data.readUInt16LE(i);

                if(code === 27){
                    i += 6;
                }else if(code === 0){
                    break;
                }else if(code >= 32 && code !== 127){
                    output += String.fromCharCode(code);
                }
            }

            return {"string": output, "removedBytes": end - byteOffset};
        }

        const end = Math.min(pos + len, data.length);

        for(let i = pos; i < end; i++){

            if(data[i] === 27){
                i += 3;
            }else if(data[i] === 0){
                break;
            }else if(data[i] >= 32 && data[i] < 127){
                output += String.fromCharCode(data[i]);
            }
        }

        return {"string": output, "removedBytes": end - byteOffset};
    }

    parseString(byteOffset, data){

        let parsedData = this.removeColorData(byteOffset, data);

        parsedData.string = parsedData.string.replace(/\*/ig,'');
        parsedData.string = parsedData.string.replace(/`/ig,'');

       // return {"buffer": data.slice(parsedData.removedBytes), "string": parsedData.string};
        return {"string": parsedData.string, "removedBytes": parsedData.removedBytes};
    }

    bDMMap(name){

        const reg = /^dm-.+$/i;
        return reg.test(name)
    }

    bHaveTamInName(name){

        const reg = /tam/i;

        return reg.test(name);
    }

    parseBasicInfo(byteOffset, data, rinfo){

        const response = this.getMatchingResponse(rinfo.address, rinfo.port, true);

        if(response === null) return;
        
        byteOffset += 6;

        if(byteOffset + 8 > data.length) return;

        const port = data.readUInt16LE(byteOffset);

        response.setValue('port', port);
        byteOffset += 8;

        const serverName = this.parseString(byteOffset, data);
        response.setValue('name', serverName.string);
        byteOffset += serverName.removedBytes;

        const mapName = this.parseString(byteOffset, data);
        response.setValue('map', mapName.string);
        byteOffset += mapName.removedBytes;
        
        const gametype = this.parseString(byteOffset, data);
        
        response.setValue('gametype', gametype.string);

        if(bLabelAsTAM){

            if(this.bDMMap(mapName.string)){

                if(this.bHaveTamInName(serverName.string)){
                    response.setValue('gametype', "TAM");
                }
            }
        }

        byteOffset += gametype.removedBytes;

        if(byteOffset + 8 > data.length) return;

        const currentPlayers = data.readInt32LE(byteOffset);
        response.setValue('currentPlayers', currentPlayers);
        byteOffset += 4;


        const maxPlayers = data.readInt32LE(byteOffset);
        response.setValue('maxPlayers', maxPlayers);
        byteOffset += 4;

        response.finishedStep(EmbedBuilder, embedColor, "basic");

    }

    getOptionValue(byteOffset, data){

        const option = this.parseString(byteOffset, data);
        const value = this.parseString(byteOffset + option.removedBytes, data);

        return {"option": option.string, "value": value.string, "removedBytes": option.removedBytes + value.removedBytes}
    }

    parseServerInfo(byteOffset, data, rinfo){


        const options = [];

        let currentOption = [];

        while(byteOffset < data.length){

           currentOption = this.getOptionValue(byteOffset, data);
           if(currentOption.removedBytes <= 0) break;

           options.push({
               "option": currentOption.option,
               "value": currentOption.value,
           });

           byteOffset += currentOption.removedBytes;

        }
    }

    getDWord(data, startOffset){

        if(startOffset + 4 > data.length) return 0;

        return data.readInt32LE(startOffset);
    }

    parsePlayer(byteOffset, data){

        if(byteOffset + 4 > data.length) return null;

        const player = {};

        player.id = data.readInt32LE(byteOffset);

        //skip rest of player id bytes
        let removed = 4;
        byteOffset += 4;

        const name = this.parseString(byteOffset, data);
        
        player.name = name.string;
        byteOffset += name.removedBytes;
        removed += name.removedBytes;

        if(byteOffset + 12 > data.length) return null;
  
        player.ping = this.getDWord(data, byteOffset);
        removed += 4;
        byteOffset += 4;

        player.score = this.getDWord(data, byteOffset);
        removed += 4;
        byteOffset += 4;

        player.team = this.getDWord(data, byteOffset);
        byteOffset += 4;
        removed += 4;

        if(player.team == 32){
            player.team = 0;
        }else if(player.team == 64){
            player.team = 1;
        }else{
            player.team = -1;
        }

        return {"player": player, "removed": removed}
    }

    parsePlayerInfo(byteOffset, data, rinfo){

        const response = this.getMatchingResponse(rinfo.address, rinfo.port);

        if(response === null){
            return;
        }

        const players = [];

        //remove packet id byte
        byteOffset += 1;

        let currentPlayer = 0;

        while(byteOffset < data.length){

            currentPlayer = this.parsePlayer(byteOffset, data);
            if(currentPlayer === null || currentPlayer.removed <= 0) break;
            byteOffset += currentPlayer.removed;
            players.push(currentPlayer.player);

        }

        response.setValue('players', players);

        response.finishedStep(EmbedBuilder, embedColor, "players");

    }

    getMatchingResponse(ip, port, bBasic){

        port = port - 1;
        
        for(let i = 0; i < this.responses.length; i++){

           const r = this.responses[i];

            if(r.ip == ip && r.port == port && !r.bGotAllData){

                if(bBasic === true){

                    if(!r.bGotBasic){
                        return r;
                    }

                }else if(r.type === 'full'){
                    return r;
                }           
            }
        }

        return null;
    }

    async autoQueryInterval(){

        try{
            
            const now = Math.floor(Date.now() * 0.001);

            this.lastAutoInterval = now;

            const servers = this.servers.getAllIpPorts();

            const autoChannelId = this.channels.getAutoQueryChannel();

            if(autoChannelId !== null){

                const dc = await this.discordClient.channels.fetch(autoChannelId);

                if(dc !== undefined){

                    for(let i = 0; i < servers.length; i++){

                        this.getFullServer(servers[i].ip, servers[i].port, dc, true);

                    }
                }
            }

        }catch(err){
            console.trace(err);
        }
    }
}