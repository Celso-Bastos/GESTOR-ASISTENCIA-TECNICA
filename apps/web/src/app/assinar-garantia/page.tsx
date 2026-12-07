import type { Metadata } from "next";
import { WarrantySigner } from "./warranty-signer";
export const metadata: Metadata = {title:"Assinar termo de garantia",robots:{index:false,follow:false},referrer:"no-referrer"};
export default function Page() { return <WarrantySigner />; }
