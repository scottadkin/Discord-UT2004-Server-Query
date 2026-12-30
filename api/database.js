import { dbFile } from "../config.js";
import {DatabaseSync} from 'node:sqlite';

const database = new DatabaseSync(`${dbFile}`);

database.exec(`PRAGMA journal_mode=WAL`);
database.exec(`PRAGMA busy_timeout=15000`);


export function simpleQuery(query, vars){

    const prepare = database.prepare(query);

    if(vars !== undefined){
        return prepare.all(...vars);
    }else{
        return prepare.all();
    }
}


