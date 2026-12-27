// The browser and API share the allowed choices and the JSON wire format.
export const statuses = ["Going", "Unavailable", "Don't know yet"] as const;
export const rides = ["Got a ride", "Looking for a ride", "Driving"] as const;

export interface PlanDetails {
  title: string;
  date: string;
  time: string;
  flex: boolean;
  location: string;
  description: string;
  cost: string;
  hostName: string;
}

export interface RSVP {
  id: string;
  name: string;
  status: (typeof statuses)[number];
  message: string;
  ride: (typeof rides)[number];
  seats: number;
  available: string;
  alternative: string;
  driverId: string;
}

export interface Account {
  nickname: string | null;
  id: string;
  name: string;
  avatar: string;
}

export interface Member extends RSVP {
  avatar?: string;
  isMe: boolean;
  isHost: boolean;
}

export interface Plan extends PlanDetails {
  id: string;
  created: string;
  isOwner: boolean;
  members: Member[];
}
